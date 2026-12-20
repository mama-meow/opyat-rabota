import { jest } from '@jest/globals';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  UnprocessableEntityException,
  NotFoundException,
} from '@nestjs/common';
import { BackupsService, safeBackupError } from '../../src/backend/modules/backups/backups.service';
import { BackupSchedulerService } from '../../src/backend/modules/backups/backup-scheduler.service';
import {
  backupsRoot,
  backupDir,
  copyStorage,
  makeDirName,
  measureDir,
  readManifest,
  removeBackupDir,
  sha256File,
} from '../../src/backend/modules/backups/backup-storage';
import {
  BackupToolError,
  sanitizeToolOutput,
} from '../../src/backend/modules/backups/pg-tools';

/**
 * Резервное копирование (Э9, ТЗ §14, R-D-69…71): создание с проверкой,
 * безопасные ошибки, удаление (R-D-70), планировщик (R-D-69).
 */

type Row = {
  id: string;
  type: string;
  status: string;
  filePath: string | null;
  fileSizeBytes: bigint | number | null;
  errorMessage: string | null;
  createdBy: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  creator: { id: string; username: string } | null;
};

function makePrisma() {
  const rows = new Map<string, Row>();

  const backup = {
    create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
      const id = randomUUID();
      const row: Row = {
        id,
        type: String(data.type),
        status: String(data.status),
        filePath: null,
        fileSizeBytes: null,
        errorMessage: null,
        createdBy: (data.createdBy as string | null) ?? null,
        startedAt: new Date(),
        finishedAt: null,
        creator: null,
      };
      rows.set(id, row);
      return row;
    }),
    findFirst: jest.fn(async ({ where }: { where: { status: string } }) => {
      for (const row of rows.values()) {
        if (row.status === where.status) return row;
      }
      return null;
    }),
    findUnique: jest.fn(async ({ where }: { where: { id: string } }) => {
      return rows.get(where.id) ?? null;
    }),
    update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = rows.get(where.id);
      if (!row) throw new Error('row not found');
      Object.assign(row, data);
      return row;
    }),
    delete: jest.fn(async ({ where }: { where: { id: string } }) => {
      rows.delete(where.id);
    }),
    findMany: jest.fn(async () => Array.from(rows.values())),
  };

  const setting = {
    findUnique: jest.fn(async () => null),
  };

  const prisma = {
    backup,
    setting,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  return { prisma, rows };
}

function makeAudit() {
  return { log: jest.fn().mockResolvedValue(undefined), logInTx: jest.fn().mockResolvedValue(undefined) };
}

function makePgTools(overrides: Partial<{ dump: jest.Mock; verify: jest.Mock }> = {}) {
  return {
    dump:
      overrides.dump ??
      jest.fn(async (dest: string) => {
        await writeFile(dest, 'PGDMP-fake-dump-content', 'utf8');
      }),
    verify: overrides.verify ?? jest.fn().mockResolvedValue(42),
  };
}

async function waitStatus(
  rows: Map<string, Row>,
  id: string,
): Promise<Row> {
  for (let i = 0; i < 300; i += 1) {
    const row = rows.get(id);
    if (row && row.status !== 'RUNNING') return row;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Таймаут ожидания завершения создания копии.');
}

let dataDir = '';

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'dormitory-backups-'));
  process.env.DORMITORY_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.DORMITORY_DATA_DIR;
  await rm(dataDir, { recursive: true, force: true });
});

describe('каталог копий (backup-storage)', () => {
  it('makeDirName: формат <YYYYMMDD-HHMMSS>_<uuid>; backupDir отсекает traversal', async () => {
    const id = randomUUID();
    const dirName = makeDirName(id, new Date('2026-12-19T15:30:45'));
    expect(dirName).toBe(`20261219-153045_${id}`);

    const root = backupsRoot(dataDir);
    expect(backupDir(root, dirName)).toContain(dirName);

    expect(() => backupDir(root, '../evil')).toThrow('Недопустимое имя');
    expect(() => backupDir(root, 'plain')).toThrow('Недопустимое имя');
    expect(() => backupDir(root, `${'../'.repeat(3)}windows`)).toThrow('Недопустимое имя');
    expect(() => backupDir(root, 'C:\\Windows\\system32')).toThrow('Недопустимое имя');
  });

  it('copyStorage без исходника → пустой каталог; с исходником — копия', async () => {
    const dest = join(dataDir, 'out1');
    await copyStorage(join(dataDir, 'no-such-storage'), dest);
    expect((await measureDir(dest)).files).toBe(0);

    const src = join(dataDir, 'storage', 'room-photos');
    await mkdir(src, { recursive: true });
    await writeFile(join(src, 'photo.jpg'), 'jpeg-bytes', 'utf8');
    const dest2 = join(dataDir, 'out2');
    await copyStorage(join(dataDir, 'storage'), dest2);
    expect((await measureDir(dest2)).files).toBe(1);
    expect(await readFile(join(dest2, 'room-photos', 'photo.jpg'), 'utf8')).toBe('jpeg-bytes');
  });

  it('sha256File и removeBackupDir: детерминировано и безопасно', async () => {
    const file = join(dataDir, 'a.bin');
    await writeFile(file, 'abc', 'utf8');
    expect(await sha256File(file)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );

    const root = backupsRoot(dataDir);
    const id = randomUUID();
    const dirName = makeDirName(id, new Date());
    const dir = backupDir(root, dirName);
    await mkdir(dir, { recursive: true });
    await removeBackupDir(root, dirName);
    await expect(stat(dir)).rejects.toThrow();
    // повторное удаление отсутствующей — не ошибка
    await removeBackupDir(root, dirName);
    await expect(removeBackupDir(root, '../escape')).rejects.toThrow();
  });
});

describe('безопасность ошибок (R-D-71)', () => {
  it('sanitizeToolOutput: строки подключения и пути вычищаются', () => {
    const dirty =
      'pg_dump: error: connection to server at "10.0.0.5", port 5432 failed: ' +
      'FATAL: password authentication failed for user "admin"\n' +
      'conn postgresql://admin:supersecret@127.0.0.1:5432/dormitory failed C:\\Users\\admin\\dump.dump';
    const clean = sanitizeToolOutput(dirty);
    expect(clean).not.toContain('supersecret');
    expect(clean).not.toContain('postgresql://');
    expect(clean).not.toContain('C:\\Users');
    expect(clean.length).toBeLessThanOrEqual(300);
  });

  it('safeBackupError: чужие ошибки обрезаются и очищаются', () => {
    expect(safeBackupError(new BackupToolError('pg_dump завершился с ошибкой (код 1).'))).toBe(
      'pg_dump завершился с ошибкой (код 1).',
    );
    const fromPath = safeBackupError(new Error('Ошибка при чтении D:\\data\\backups\\x.dump'));
    expect(fromPath).not.toContain('D:\\data');
    expect(safeBackupError('строка')).toBe('Непредвиденная ошибка при работе с резервной копией.');
  });
});

describe('BackupsService.create', () => {
  it('успех: RUNNING→COMPLETED, manifest, storage, аудит, возврат 201-данных', async () => {
    const { prisma, rows } = makePrisma();
    const audit = makeAudit();
    const pgTools = makePgTools();
    const service = new BackupsService(prisma as never, audit as never, pgTools as never);

    // исходный storage (фото + документы)
    const photos = join(dataDir, 'storage', 'room-photos');
    await mkdir(photos, { recursive: true });
    await writeFile(join(photos, 'main.jpg'), 'jpg', 'utf8');
    const docs = join(dataDir, 'storage', 'student-documents');
    await mkdir(docs, { recursive: true });
    await writeFile(join(docs, 'doc.pdf'), 'pdf', 'utf8');

    const { data } = await service.create({
      type: 'MANUAL',
      actor: { id: 'admin-1', username: 'admin', role: 'ADMIN' },
    });
    expect(data.status).toBe('RUNNING');

    const row = await waitStatus(rows, data.id);
    expect(row.status).toBe('COMPLETED');
    expect(row.filePath).toBeTruthy();
    expect(Number(row.fileSizeBytes)).toBeGreaterThan(0);
    expect(row.finishedAt).toBeInstanceOf(Date);
    expect(row.errorMessage).toBeNull();

    const dir = backupDir(backupsRoot(dataDir), row.filePath!);
    const manifest = await readManifest(dir);
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.backupId).toBe(data.id);
    expect(manifest.database.format).toBe('pg_dump -Fc');
    expect(manifest.database.objects).toBe(42);
    expect(manifest.database.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.storage.files).toBe(2);
    expect(manifest.secretsIncluded).toBe(false); // ТЗ §14: без секретов

    // копия storage на месте
    expect(await readFile(join(dir, 'storage', 'room-photos', 'main.jpg'), 'utf8')).toBe('jpg');

    // аудит: начало (в транзакции) + завершение
    expect(audit.logInTx).toHaveBeenCalledTimes(1);
    const start = audit.logInTx.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(start.action).toBe('BACKUP_CREATE');
    expect(start.newValues).toMatchObject({ status: 'RUNNING', type: 'MANUAL' });
    expect(audit.log).toHaveBeenCalledTimes(1);
    const end = audit.log.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(end.action).toBe('BACKUP_CREATE');
    expect(end.newValues).toMatchObject({ status: 'COMPLETED' });
  });

  it('параллельная операция (RUNNING) → 422', async () => {
    const { prisma, rows } = makePrisma();
    rows.set(randomUUID(), {
      id: randomUUID(),
      type: 'MANUAL',
      status: 'RUNNING',
      filePath: null,
      fileSizeBytes: null,
      errorMessage: null,
      createdBy: null,
      startedAt: new Date(),
      finishedAt: null,
      creator: null,
    });
    const service = new BackupsService(
      prisma as never,
      makeAudit() as never,
      makePgTools() as never,
    );
    await expect(
      service.create({ type: 'MANUAL', actor: null }),
    ).rejects.toThrow(UnprocessableEntityException);
  });

  it('ошибка pg_dump → FAILED, безопасный текст, папка удалена, аудит', async () => {
    const { prisma, rows } = makePrisma();
    const audit = makeAudit();
    const pgTools = makePgTools({
      dump: jest.fn(async () => {
        throw new BackupToolError(
          'pg_dump завершился с ошибкой (код 1). <connection> auth failed.',
        );
      }),
    });
    const service = new BackupsService(prisma as never, audit as never, pgTools as never);

    const { data } = await service.create({ type: 'MANUAL', actor: null });
    const row = await waitStatus(rows, data.id);

    expect(row.status).toBe('FAILED');
    expect(row.filePath).toBeNull();
    expect(row.errorMessage).toContain('pg_dump');
    expect(row.errorMessage).not.toContain('://');

    const root = backupsRoot(dataDir);
    await expect(stat(backupDir(root, row.filePath ?? makeDirName(data.id, new Date())))).rejects.toThrow();

    const end = audit.log.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(end.newValues).toMatchObject({ status: 'FAILED' });
  });

  it('пустой дамп → FAILED (проверка результата, ТЗ §14)', async () => {
    const { prisma, rows } = makePrisma();
    const pgTools = makePgTools({
      dump: jest.fn(async (dest: string) => {
        await writeFile(dest, '', 'utf8');
      }),
    });
    const service = new BackupsService(
      prisma as never,
      makeAudit() as never,
      pgTools as never,
    );
    const { data } = await service.create({ type: 'AUTO', actor: null });
    const row = await waitStatus(rows, data.id);
    expect(row.status).toBe('FAILED');
    expect(row.errorMessage).toBe('Файл дампа пуст.');
  });
});

describe('BackupsService.remove (R-D-70)', () => {
  function seed(rows: Map<string, Row>, overrides: Partial<Row> = {}): Row {
    const id = overrides.id ?? randomUUID();
    const row: Row = {
      id,
      type: 'MANUAL',
      status: 'COMPLETED',
      filePath: null,
      fileSizeBytes: 100,
      errorMessage: null,
      createdBy: 'admin-1',
      startedAt: new Date(),
      finishedAt: new Date(),
      creator: null,
      ...overrides,
    };
    rows.set(id, row);
    return row;
  }

  it('успех: папка и запись удалены, аудит BACKUP_DELETE', async () => {
    const { prisma, rows } = makePrisma();
    const audit = makeAudit();
    const root = backupsRoot(dataDir);
    const id = randomUUID();
    const dirName = makeDirName(id, new Date());
    await mkdir(backupDir(root, dirName), { recursive: true });
    seed(rows, { id, filePath: dirName });

    const service = new BackupsService(
      prisma as never,
      audit as never,
      makePgTools() as never,
    );
    const { data } = await service.remove(id, {
      id: 'admin-1',
      username: 'admin',
      role: 'ADMIN',
    });

    expect(data).toEqual({ id });
    expect(rows.has(id)).toBe(false);
    await expect(stat(backupDir(root, dirName))).rejects.toThrow();
    expect(audit.logInTx).toHaveBeenCalledTimes(1);
    const entry = audit.logInTx.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(entry.action).toBe('BACKUP_DELETE');
  });

  it('RUNNING → 422; неизвестный id → 404', async () => {
    const { prisma, rows } = makePrisma();
    const service = new BackupsService(
      prisma as never,
      makeAudit() as never,
      makePgTools() as never,
    );
    const actor = { id: 'a', username: 'a', role: 'ADMIN' as const };
    const running = seed(rows, { status: 'RUNNING' });
    await expect(service.remove(running.id, actor)).rejects.toThrow(
      UnprocessableEntityException,
    );
    await expect(service.remove(randomUUID(), actor)).rejects.toThrow(NotFoundException);
  });

  it('filePath вне каталога копий → отказ, запись не удаляется', async () => {
    const { prisma, rows } = makePrisma();
    const service = new BackupsService(
      prisma as never,
      makeAudit() as never,
      makePgTools() as never,
    );
    const row = seed(rows, { filePath: '../../../Windows' });
    await expect(
      service.remove(row.id, { id: 'a', username: 'a', role: 'ADMIN' }),
    ).rejects.toThrow('Недопустимое имя каталога резервной копии.');
    expect(rows.has(row.id)).toBe(true);
  });
});

describe('планировщик (R-D-69)', () => {
  function makeScheduler(settingValue: unknown, existingAuto: boolean) {
    const prisma = {
      setting: {
        findUnique: jest.fn(async () =>
          settingValue === undefined ? null : { key: 'backup.schedule', value: settingValue },
        ),
      },
      backup: {
        findFirst: jest.fn(async () => (existingAuto ? { id: 'auto-1' } : null)),
      },
    };
    const backups = { create: jest.fn().mockResolvedValue({ data: { id: 'x', status: 'RUNNING' } }) };
    const scheduler = new BackupSchedulerService(prisma as never, backups as never);
    return { scheduler, prisma, backups };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-19T10:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('выключен → не запускает', async () => {
    const { scheduler, backups } = makeScheduler({ enabled: false, time: '00:00' }, false);
    await scheduler.tick();
    expect(backups.create).not.toHaveBeenCalled();
  });

  it('время не наступило → не запускает', async () => {
    const { scheduler, backups } = makeScheduler({ enabled: true, time: '23:30' }, false);
    await scheduler.tick();
    expect(backups.create).not.toHaveBeenCalled();
  });

  it('время прошло, AUTO за сутки нет → catch-up запускает AUTO', async () => {
    const { scheduler, backups } = makeScheduler({ enabled: true, time: '00:00' }, false);
    await scheduler.tick();
    expect(backups.create).toHaveBeenCalledTimes(1);
    expect(backups.create.mock.calls[0]?.[0]).toEqual({ type: 'AUTO', actor: null });
  });

  it('AUTO за сутки уже есть → без дублей', async () => {
    const { scheduler, backups } = makeScheduler({ enabled: true, time: '00:00' }, true);
    await scheduler.tick();
    expect(backups.create).not.toHaveBeenCalled();
  });

  it('нет строки настройки → default (включено, 00:00) → catch-up', async () => {
    const { scheduler, backups } = makeScheduler(undefined, false);
    await scheduler.tick();
    expect(backups.create).toHaveBeenCalledTimes(1);
  });

  it('ошибка create (422 «идёт операция») не роняет тик', async () => {
    const { scheduler, backups } = makeScheduler({ enabled: true, time: '00:00' }, false);
    backups.create.mockRejectedValue(
      new UnprocessableEntityException('Уже выполняется операция.'),
    );
    await expect(scheduler.tick()).resolves.toBeUndefined();
  });
});
