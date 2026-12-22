import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Backup } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction } from '../../database/transactions';
import { getDataDir } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  BackupCreateResult,
  BackupItem,
} from '../../../shared/types/backups';
import {
  backupsRoot,
  backupDir,
  copyStorage,
  DUMP_FILE,
  makeDirName,
  MANIFEST_FILE,
  measureDir,
  removeBackupDir,
  sha256File,
  STORAGE_DIR,
  writeManifest,
  type BackupManifest,
} from './backup-storage';
import {
  readRestorePlan,
  removeRestorePlan,
  writeRestorePlan,
  type RestorePlan,
} from '../../../shared/backup-paths';
import { BackupToolError, PgTools, sanitizeToolOutput } from './pg-tools';
import { join } from 'node:path';
import { mkdir, rm, stat } from 'node:fs/promises';

/**
 * Резервное копирование (ТЗ §14, API §16.18, R-D-69…71):
 * - POST /backups → 201 RUNNING, фоновое создание (pg_dump -Fc → проверка
 *   `pg_restore --list` → копия `storage/` → manifest.json) → COMPLETED/FAILED;
 * - без параллельных конфликтующих операций (шлюз + статус RUNNING);
 * - ошибки — безопасные (без секретов, путей, строк подключения);
 * - удаление — только ADMIN, только из каталога копий, нельзя RUNNING (R-D-70);
 * - автоудаления нет (ТЗ §14: без утверждённой политики);
 * - restore: prepare (maintenance + план для Electron) → complete/abort;
 *   состояние переживает перезапуск Backend (Setting `system.restore`).
 *   pg_restore откатывает Setting к моменту дампа, поэтому при старте
 *   состояние и maintenance восстанавливаются из файла плана (R-D-71),
 *   а строка исходной копии согласуется с диском при завершении.
 */

/** Внутренний ключ состояния restore (не в whitelist API §16.19). */
export const RESTORE_STATE_KEY = 'system.restore';

/** Состояние restore в Setting: значение Json. */
function restoreStateMatches(value: unknown, backupId: string): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { backupId?: unknown }).backupId === backupId
  );
}

@Injectable()
export class BackupsService implements OnModuleInit {
  private readonly logger = new Logger(BackupsService.name);
  /** Идентификаторы копий, создающихся прямо сейчас (защита от гонок). */
  private readonly active = new Set<string>();
  /** Шлюз: проверка «нет параллельных операций» + создание/удаление записи. */
  private gate: Promise<void> = Promise.resolve();
  /** Флаг «restore идёт» в памяти (истина — состояние в Setting читается). */
  private restoreActive = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pgTools: PgTools,
  ) {}

  /**
   * Восстановление состояния restore после рестарта (R-D-71): pg_restore
   * откатывает Setting к моменту дампа (состояние писалось позже), поэтому
   * при наличии плана на диске maintenance и `system.restore` выставляются
   * заново — до начала приёма запросов, пока не пришёл complete/abort.
   */
  async onModuleInit(): Promise<void> {
    let plan: RestorePlan | null = null;
    try {
      plan = await readRestorePlan(getDataDir());
    } catch {
      return; // нет плана — обычный запуск
    }
    if (!plan) return;
    try {
      const state = { backupId: plan.backupId, startedAt: plan.startedAt };
      await this.prisma.setting.upsert({
        where: { key: RESTORE_STATE_KEY },
        create: {
          key: RESTORE_STATE_KEY,
          value: state,
          description: 'Активное восстановление из резервной копии (внутреннее).',
        },
        update: { value: state },
      });
      await this.prisma.setting.upsert({
        where: { key: 'system.maintenance' },
        create: {
          key: 'system.maintenance',
          value: true,
          description: 'Аварийный режим обслуживания (restore): мутации блокируются.',
        },
        update: { value: true },
      });
      this.restoreActive = true;
      this.logger.warn('Незавершённое восстановление: состояние восстановлено из плана.');
    } catch (error) {
      this.logger.error(`Не удалось восстановить состояние restore: ${(error as Error).message}`);
    }
  }

  private async withGate<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.gate;
    let release!: () => void;
    this.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** Есть ли сейчас операция (RUNNING в БД или в памяти). */
  private async findRunning(): Promise<Backup | null> {
    return this.prisma.backup.findFirst({ where: { status: 'RUNNING' } });
  }

  /** Идёт ли restore (память + состояние в Setting, переживает рестарт). */
  private async restoreInProgress(): Promise<boolean> {
    if (this.restoreActive) return true;
    const state = await this.prisma.setting.findUnique({
      where: { key: RESTORE_STATE_KEY },
    });
    return state !== null;
  }

  /** POST /backups (API §16.18): 201 + RUNNING, создание в фоне. */
  async create(input: {
    type: 'MANUAL' | 'AUTO';
    actor: AuthUser | null;
  }): Promise<{ data: BackupCreateResult }> {
    return this.withGate(async () => {
      if (await this.restoreInProgress()) {
        throw new UnprocessableEntityException(
          'Выполняется восстановление из резервной копии. Дождитесь его завершения.',
        );
      }
      const running = await this.findRunning();
      if (running) {
        throw new UnprocessableEntityException(
          'Уже выполняется операция резервного копирования. Дождитесь её завершения.',
        );
      }

      const row = await withTransaction(this.prisma, async (tx) => {
        const created = await tx.backup.create({
          data: {
            type: input.type,
            status: 'RUNNING',
            createdBy: input.actor?.id ?? null,
          },
        });
        // Событие в транзакции: журнал фиксирует начало операции (ТЗ §12)
        await this.audit.logInTx(tx, {
          userId: input.actor?.id ?? null,
          action: 'BACKUP_CREATE',
          entityType: 'Backup',
          entityId: created.id,
          newValues: { status: 'RUNNING', type: input.type },
          description:
            input.type === 'AUTO'
              ? 'Автоматическое резервное копирование начато'
              : 'Создание резервной копии начато',
        });
        return created;
      });

      this.active.add(row.id);
      void this.runCreation(row).finally(() => this.active.delete(row.id));

      return { data: { id: row.id, status: 'RUNNING' } };
    });
  }

  /** Фоновое создание: дамп → проверка → storage → manifest → статус. */
  private async runCreation(row: Backup): Promise<void> {
    const root = backupsRoot(getDataDir());
    const dirName = makeDirName(row.id, new Date());
    const dir = join(root, dirName);
    let finished = false;

    try {
      await mkdir(dir, { recursive: true });

      const dumpPath = join(dir, DUMP_FILE);
      await this.pgTools.dump(dumpPath);

      const dumpStat = await stat(dumpPath);
      if (dumpStat.size <= 0) {
        throw new BackupToolError('Файл дампа пуст.');
      }
      const objects = await this.pgTools.verify(dumpPath);

      const storageDest = join(dir, STORAGE_DIR);
      await copyStorage(join(getDataDir(), 'storage'), storageDest);
      const storageStats = await measureDir(storageDest);

      const manifest: BackupManifest = {
        manifestVersion: 1,
        backupId: row.id,
        type: row.type,
        createdAt: new Date().toISOString(),
        appVersion: process.env.APP_VERSION ?? '0.0.0',
        database: {
          file: DUMP_FILE,
          format: 'pg_dump -Fc',
          bytes: dumpStat.size,
          sha256: await sha256File(dumpPath),
          objects,
        },
        storage: storageStats,
        secretsIncluded: false,
      };
      await writeManifest(dir, manifest);

      const totalBytes = dumpStat.size + storageStats.bytes;
      await this.prisma.backup.update({
        where: { id: row.id },
        data: {
          status: 'COMPLETED',
          filePath: dirName,
          fileSizeBytes: totalBytes,
          finishedAt: new Date(),
        },
      });
      finished = true;

      await this.audit.log({
        userId: row.createdBy,
        action: 'BACKUP_CREATE',
        entityType: 'Backup',
        entityId: row.id,
        newValues: {
          status: 'COMPLETED',
          type: row.type,
          bytes: totalBytes,
          storageFiles: storageStats.files,
          objects,
        },
        description: 'Создание резервной копии завершено успешно',
      });
    } catch (error) {
      const message = safeBackupError(error);
      this.logger.error(`Создание копии ${row.id} не удалось: ${message}`);
      try {
        if (!finished) {
          // Частичная папка без manifest — не копия; убираем ДО фиксации
          // статуса, чтобы после FAILED папки гарантированно уже не было
          // (раньше rm шёл после update — окно гонки для polling-клиентов).
          await rm(dir, { recursive: true, force: true }).catch(() => undefined);
        }
        await this.prisma.backup.update({
          where: { id: row.id },
          data: {
            status: 'FAILED',
            errorMessage: message,
            finishedAt: new Date(),
          },
        });
        await this.audit.log({
          userId: row.createdBy,
          action: 'BACKUP_CREATE',
          entityType: 'Backup',
          entityId: row.id,
          newValues: { status: 'FAILED', type: row.type },
          description: 'Создание резервной копии завершилось ошибкой',
        });
      } catch (secondary) {
        this.logger.error(`Не удалось зафиксировать ошибку копии ${row.id}.`);
        void secondary;
      }
    }
  }

  /** GET /backups (API §16.18): метаданные, новые сверху. */
  async list(): Promise<{ data: BackupItem[] }> {
    const rows = await this.prisma.backup.findMany({
      orderBy: { startedAt: 'desc' },
      take: 200,
      include: { creator: { select: { id: true, username: true } } },
    });
    return { data: rows.map(toItem) };
  }

  /** GET /backups/:id: статус для polling (RUNNING|COMPLETED|FAILED). */
  async get(id: string): Promise<{ data: BackupItem }> {
    const row = await this.prisma.backup.findUnique({
      where: { id },
      include: { creator: { select: { id: true, username: true } } },
    });
    if (!row) throw new NotFoundException('Резервная копия не найдена.');
    return { data: toItem(row) };
  }

  /** DELETE /backups/:id (R-D-70): только ADMIN, нельзя RUNNING. */
  async remove(id: string, actor: AuthUser): Promise<{ data: { id: string } }> {
    return this.withGate(async () => {
      if (await this.restoreInProgress()) {
        throw new UnprocessableEntityException(
          'Выполняется восстановление из резервной копии. Дождитесь его завершения.',
        );
      }
      const row = await this.prisma.backup.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Резервная копия не найдена.');
      if (row.status === 'RUNNING' || this.active.has(id)) {
        throw new UnprocessableEntityException(
          'Нельзя удалить резервную копию, которая создаётся.',
        );
      }
      const running = await this.findRunning();
      if (running) {
        throw new UnprocessableEntityException(
          'Уже выполняется операция резервного копирования. Дождитесь её завершения.',
        );
      }

      if (row.filePath) {
        // путь валидируется: только каталог резервных копий (R-D-70)
        await removeBackupDir(backupsRoot(getDataDir()), row.filePath);
      }

      await withTransaction(this.prisma, async (tx) => {
        await tx.backup.delete({ where: { id } });
        await this.audit.logInTx(tx, {
          userId: actor.id,
          action: 'BACKUP_DELETE',
          entityType: 'Backup',
          entityId: id,
          previousValues: { type: row.type, status: row.status },
          description: 'Удаление резервной копии',
        });
      });

      return { data: { id } };
    });
  }

  /**
   * POST /backups/:id/restore (API §16.18, R-D-71): подготовка —
   * валидации, maintenance=true, план для Electron, состояние в Setting
   * (переживает перезапуск Backend). Дальнейшие шаги — Electron IPC
   * `backups:restore` → complete/abort.
   */
  async prepareRestore(
    id: string,
    actor: AuthUser,
  ): Promise<{ data: { backupId: string; status: 'RESTORING' } }> {
    return this.withGate(async () => {
      if (await this.restoreInProgress()) {
        throw new UnprocessableEntityException(
          'Восстановление уже выполняется. Дождитесь его завершения.',
        );
      }
      const running = await this.findRunning();
      if (running || this.active.size > 0) {
        throw new UnprocessableEntityException(
          'Уже выполняется операция резервного копирования. Дождитесь её завершения.',
        );
      }

      const row = await this.prisma.backup.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Резервная копия не найдена.');
      if (row.status !== 'COMPLETED') {
        throw new UnprocessableEntityException(
          'Восстановление возможно только из завершённой копии (COMPLETED).',
        );
      }
      if (!row.filePath) {
        throw new UnprocessableEntityException('Файлы резервной копии отсутствуют.');
      }

      // Путь валидируется (только каталог копий), дамп и manifest — на месте
      const dir = backupDir(backupsRoot(getDataDir()), row.filePath);
      try {
        await stat(join(dir, MANIFEST_FILE));
        await stat(join(dir, DUMP_FILE));
      } catch {
        throw new UnprocessableEntityException(
          'Файлы резервной копии не найдены или повреждены.',
        );
      }

      const plan: RestorePlan = {
        backupId: row.id,
        dirName: row.filePath,
        startedAt: new Date().toISOString(),
      };
      await writeRestorePlan(getDataDir(), plan);

      try {
        await withTransaction(this.prisma, async (tx) => {
          await tx.setting.upsert({
            where: { key: RESTORE_STATE_KEY },
            create: {
              key: RESTORE_STATE_KEY,
              value: { backupId: row.id, startedAt: plan.startedAt },
              description: 'Активное восстановление из резервной копии (внутреннее).',
            },
            update: {
              value: { backupId: row.id, startedAt: plan.startedAt },
            },
          });
          await tx.setting.upsert({
            where: { key: 'system.maintenance' },
            create: {
              key: 'system.maintenance',
              value: true,
              description: 'Аварийный режим обслуживания (restore): мутации блокируются.',
            },
            update: { value: true },
          });
          await this.audit.logInTx(tx, {
            userId: actor.id,
            action: 'RESTORE_PREPARE',
            entityType: 'Backup',
            entityId: row.id,
            newValues: { status: 'RESTORING' },
            description: 'Подготовка восстановления из резервной копии',
          });
        });
      } catch (error) {
        await removeRestorePlan(getDataDir()).catch(() => undefined);
        throw error;
      }

      this.restoreActive = true;
      return { data: { backupId: row.id, status: 'RESTORING' as const } };
    });
  }

  /** POST /backups/:id/restore/complete: снятие maintenance после restore. */
  async completeRestore(
    id: string,
    actor: AuthUser,
  ): Promise<{ data: { backupId: string; status: 'RESTORED' } }> {
    await this.finishRestore(id, actor, 'RESTORE_COMPLETE', 'Восстановление из резервной копии завершено');
    return { data: { backupId: id, status: 'RESTORED' as const } };
  }

  /** POST /backups/:id/restore/abort: отмена restore, снятие maintenance. */
  async abortRestore(
    id: string,
    actor: AuthUser,
  ): Promise<{ data: { backupId: string; status: 'ABORTED' } }> {
    await this.finishRestore(id, actor, 'RESTORE_ABORT', 'Восстановление из резервной копии отменено');
    return { data: { backupId: id, status: 'ABORTED' as const } };
  }

  private async finishRestore(
    id: string,
    actor: AuthUser,
    action: 'RESTORE_COMPLETE' | 'RESTORE_ABORT',
    description: string,
  ): Promise<void> {
    const state = await this.prisma.setting.findUnique({
      where: { key: RESTORE_STATE_KEY },
    });
    if (!state || !restoreStateMatches(state.value, id)) {
      throw new UnprocessableEntityException('Активное восстановление этой копии не найдено.');
    }

    // pg_restore откатывает каталог копий: строка исходной копии возвращается
    // в RUNNING с filePath=null (путь пишется после дампа). Согласуем её с
    // диском: каталог берётся из строки или из плана restore; файлы проверены
    // при prepare и остаются на месте (R-D-71).
    const row = await this.prisma.backup.findUnique({ where: { id } });
    const rolledBack = row !== null && row.status === 'RUNNING';
    let dirName: string | null = row?.filePath ?? null;
    let restoredSize: bigint | null = null;
    if (rolledBack) {
      if (dirName === null) {
        const plan = await readRestorePlan(getDataDir()).catch(() => null);
        if (plan && plan.backupId === id) dirName = plan.dirName;
      }
      if (dirName !== null) {
        try {
          const dumpPath = join(backupDir(backupsRoot(getDataDir()), dirName), DUMP_FILE);
          restoredSize = BigInt((await stat(dumpPath)).size);
        } catch {
          restoredSize = null;
        }
      }
    }

    await withTransaction(this.prisma, async (tx) => {
      if (rolledBack) {
        await tx.backup.updateMany({
          where: { id, status: 'RUNNING' },
          data: {
            status: 'COMPLETED',
            finishedAt: new Date(),
            errorMessage: null,
            ...(dirName !== null ? { filePath: dirName } : {}),
            ...(restoredSize !== null ? { fileSizeBytes: restoredSize } : {}),
          },
        });
      }
      await tx.setting.deleteMany({ where: { key: RESTORE_STATE_KEY } });
      await tx.setting.upsert({
        where: { key: 'system.maintenance' },
        create: {
          key: 'system.maintenance',
          value: false,
          description: 'Аварийный режим обслуживания (restore): мутации блокируются.',
        },
        update: { value: false },
      });
      await this.audit.logInTx(tx, {
        userId: actor.id,
        action,
        entityType: 'Backup',
        entityId: id,
        newValues: { status: action === 'RESTORE_COMPLETE' ? 'RESTORED' : 'ABORTED' },
        description,
      });
    });

    this.restoreActive = false;
    await removeRestorePlan(getDataDir()).catch(() => undefined);
  }
}

type BackupWithCreator = Backup & {
  creator: { id: string; username: string } | null;
};

function toItem(row: BackupWithCreator): BackupItem {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    sizeBytes: row.fileSizeBytes === null ? null : Number(row.fileSizeBytes),
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    errorMessage: row.errorMessage,
    creator: row.creator,
    hasFile: row.filePath !== null,
  };
}

/**
 * Безопасное сообщение об ошибке (R-D-71): без секретов, строк подключения
 * и абсолютных путей; длина ограничена. Неизвестные ошибки — обобщённо.
 */
export function safeBackupError(error: unknown): string {
  if (error instanceof BackupToolError) return error.message.slice(0, 300);
  if (error instanceof Error) {
    const sanitized = sanitizeToolOutput(error.message);
    if (!sanitized) return 'Непредвиденная ошибка при работе с резервной копией.';
    // Свои сообщения (русские) не содержат путей; чужие — приводим к <path>
    return sanitized;
  }
  return 'Непредвиденная ошибка при работе с резервной копией.';
}
