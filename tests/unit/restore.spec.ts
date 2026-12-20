import { jest } from '@jest/globals';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import { UnprocessableEntityException } from '@nestjs/common';
import { MaintenanceGuard } from '../../src/backend/common/guards/maintenance.guard';
import {
  BackupsService,
  RESTORE_STATE_KEY,
} from '../../src/backend/modules/backups/backups.service';
import {
  makeDirName,
  readRestorePlan,
  writeRestorePlan,
} from '../../src/shared/backup-paths';
import { BackupToolError } from '../../src/shared/pg-tools';
import { runRestoreProcedure, type RestoreManager } from '../../electron/restore';

/**
 * Restore и режим обслуживания (Э9, R-D-71): prepare/complete/abort,
 * MaintenanceGuard (422 на мутации), процедура Electron (стоп →
 * pg_restore → storage → старт), безопасность ошибок.
 */

let dataDir = '';

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'dormitory-restore-'));
  process.env.DORMITORY_DATA_DIR = dataDir;
});

afterEach(async () => {
  delete process.env.DORMITORY_DATA_DIR;
  await rm(dataDir, { recursive: true, force: true });
});

function makeContext(method: string, path: string): ExecutionContext {
  const req = { method, path };
  return {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => ({}),
      getNext: () => undefined,
    }),
  } as unknown as ExecutionContext;
}

describe('MaintenanceGuard (режим обслуживания restore)', () => {
  function makeGuard(maintenance: boolean) {
    const prisma = {
      setting: {
        findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
          where.key === 'system.maintenance' ? { key: where.key, value: maintenance } : null,
        ),
      },
    };
    return { guard: new MaintenanceGuard(prisma as never), prisma };
  }

  it('GET всегда разрешены; maintenance выключен — мутации разрешены', async () => {
    const off = makeGuard(false).guard;
    await expect(off.canActivate(makeContext('GET', '/api/v1/students'))).resolves.toBe(true);
    await expect(off.canActivate(makeContext('POST', '/api/v1/students'))).resolves.toBe(true);
  });

  it('maintenance включён: мутации → 422, чтение — разрешено', async () => {
    const on = makeGuard(true).guard;
    await expect(on.canActivate(makeContext('GET', '/api/v1/students'))).resolves.toBe(true);
    await expect(
      on.canActivate(makeContext('POST', '/api/v1/students')),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      on.canActivate(makeContext('PATCH', '/api/v1/settings/backup.schedule')),
    ).rejects.toThrow('восстановление из резервной копии');
    await expect(on.canActivate(makeContext('DELETE', '/api/v1/backups/x'))).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('в maintenance разрешены login/logout и complete/abort restore', async () => {
    const on = makeGuard(true).guard;
    const id = randomUUID();
    await expect(
      on.canActivate(makeContext('POST', '/api/v1/auth/login')),
    ).resolves.toBe(true);
    await expect(
      on.canActivate(makeContext('POST', '/api/v1/auth/logout')),
    ).resolves.toBe(true);
    await expect(
      on.canActivate(makeContext('POST', `/api/v1/backups/${id}/restore/complete`)),
    ).resolves.toBe(true);
    await expect(
      on.canActivate(makeContext('POST', `/api/v1/backups/${id}/restore/abort`)),
    ).resolves.toBe(true);
    // сам prepare — блокируется (второй restore невозможен)
    await expect(
      on.canActivate(makeContext('POST', `/api/v1/backups/${id}/restore`)),
    ).rejects.toThrow(UnprocessableEntityException);
  });
});

/** Фейковый Prisma: backup + setting в памяти. */
function makeRestoreHarness(row: Record<string, unknown> | null) {
  const settings = new Map<string, unknown>();
  const backup = {
    findUnique: jest.fn(async () => row),
    findFirst: jest.fn(async () => null),
    updateMany: jest.fn(
      async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (row && row.status === where.status) {
          Object.assign(row, data);
          return { count: 1 };
        }
        return { count: 0 };
      },
    ),
  };
  const setting = {
    findUnique: jest.fn(async ({ where }: { where: { key: string } }) =>
      settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null,
    ),
    upsert: jest.fn(
      async ({
        where,
        create,
        update,
      }: {
        where: { key: string };
        create: { value: unknown };
        update: { value: unknown };
      }) => {
        const key = where.key;
        if (!settings.has(key)) settings.set(key, create.value);
        else settings.set(key, update.value);
        return { key, value: settings.get(key) };
      },
    ),
    deleteMany: jest.fn(async ({ where }: { where: { key: string } }) => {
      const existed = settings.delete(where.key);
      return { count: existed ? 1 : 0 };
    }),
  };
  const audit = {
    log: jest.fn().mockResolvedValue(undefined),
    logInTx: jest.fn().mockResolvedValue(undefined),
  };
  const prisma = {
    backup,
    setting,
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };
  const service = new BackupsService(
    prisma as never,
    audit as never,
    { dump: jest.fn(), verify: jest.fn() } as never,
  );
  return { service, settings, prisma, audit };
}

/** Создаёт «готовую» копию на диске: manifest + дамп + storage. */
async function seedBackupDir(id: string): Promise<string> {
  const dirName = makeDirName(id, new Date());
  const dir = join(dataDir, 'backups', dirName);
  await mkdir(join(dir, 'storage', 'room-photos'), { recursive: true });
  await writeFile(join(dir, 'manifest.json'), '{"manifestVersion":1}', 'utf8');
  await writeFile(join(dir, 'database.dump'), 'PGDMP', 'utf8');
  await writeFile(join(dir, 'storage', 'room-photos', 'a.jpg'), 'jpg', 'utf8');
  return dirName;
}

const ACTOR = { id: 'admin-1', username: 'admin', role: 'ADMIN' as const };

describe('BackupsService.prepareRestore', () => {
  it('успех: maintenance=true, состояние, план на диске, аудит RESTORE_PREPARE', async () => {
    const id = randomUUID();
    const dirName = await seedBackupDir(id);
    const { service, settings, audit } = makeRestoreHarness({
      id,
      status: 'COMPLETED',
      filePath: dirName,
    });

    const { data } = await service.prepareRestore(id, ACTOR);
    expect(data).toEqual({ backupId: id, status: 'RESTORING' });

    expect(settings.get('system.maintenance')).toBe(true);
    expect(settings.get(RESTORE_STATE_KEY)).toMatchObject({ backupId: id });

    const plan = await readRestorePlan(dataDir);
    expect(plan).toMatchObject({ backupId: id, dirName });

    expect(audit.logInTx).toHaveBeenCalledTimes(1);
    const entry = audit.logInTx.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(entry.action).toBe('RESTORE_PREPARE');

    // create блокируется во время restore
    await expect(service.create({ type: 'MANUAL', actor: null })).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('отклонения: нет копии, не COMPLETED, нет файлов, уже идёт restore', async () => {
    const id = randomUUID();
    const dirName = await seedBackupDir(id);

    const missing = makeRestoreHarness(null);
    await expect(missing.service.prepareRestore(id, ACTOR)).rejects.toThrow('не найдена');

    const running = makeRestoreHarness({ id, status: 'RUNNING', filePath: dirName });
    await expect(running.service.prepareRestore(id, ACTOR)).rejects.toThrow('COMPLETED');

    const noFile = makeRestoreHarness({ id, status: 'COMPLETED', filePath: null });
    await expect(noFile.service.prepareRestore(id, ACTOR)).rejects.toThrow('отсутствуют');

    const corrupt = makeRestoreHarness({ id, status: 'COMPLETED', filePath: dirName });
    await rm(join(dataDir, 'backups', dirName, 'database.dump'));
    await expect(corrupt.service.prepareRestore(id, ACTOR)).rejects.toThrow('повреждены');
  });

  it('второй restore → 422; бэкап в процессе → 422', async () => {
    const id = randomUUID();
    const dirName = await seedBackupDir(id);
    const { service, settings } = makeRestoreHarness({
      id,
      status: 'COMPLETED',
      filePath: dirName,
    });
    settings.set(RESTORE_STATE_KEY, { backupId: randomUUID(), startedAt: 'x' });
    await expect(service.prepareRestore(id, ACTOR)).rejects.toThrow('уже выполняется');
  });
});

describe('BackupsService.complete/abortRestore', () => {
  function harnessWithState(backupId: string) {
    const id = randomUUID();
    const h = makeRestoreHarness({ id, status: 'COMPLETED', filePath: null });
    h.settings.set(RESTORE_STATE_KEY, { backupId, startedAt: '2026-12-19T00:00:00Z' });
    h.settings.set('system.maintenance', true);
    return { ...h, id };
  }

  it('complete: снимает maintenance, чистит состояние, аудит, удаляет план', async () => {
    const backupId = randomUUID();
    await writeRestorePlan(dataDir, {
      backupId,
      dirName: makeDirName(backupId, new Date()),
      startedAt: '2026-12-19T00:00:00Z',
    });
    const { service, settings, audit } = harnessWithState(backupId);

    const { data } = await service.completeRestore(backupId, ACTOR);
    expect(data).toEqual({ backupId, status: 'RESTORED' });
    expect(settings.has(RESTORE_STATE_KEY)).toBe(false);
    expect(settings.get('system.maintenance')).toBe(false);
    expect(audit.logInTx.mock.calls[0]?.[1]).toMatchObject({ action: 'RESTORE_COMPLETE' });
    expect(await readRestorePlan(dataDir)).toBeNull();
  });

  it('abort: снимает maintenance, аудит RESTORE_ABORT', async () => {
    const backupId = randomUUID();
    const { service, settings, audit } = harnessWithState(backupId);
    const { data } = await service.abortRestore(backupId, ACTOR);
    expect(data).toEqual({ backupId, status: 'ABORTED' });
    expect(settings.get('system.maintenance')).toBe(false);
    expect(audit.logInTx.mock.calls[0]?.[1]).toMatchObject({ action: 'RESTORE_ABORT' });
  });

  it('без состояния или с чужим backupId → 422, maintenance не снимается', async () => {
    const backupId = randomUUID();
    const other = randomUUID();
    const { service, settings } = harnessWithState(other);
    await expect(service.completeRestore(backupId, ACTOR)).rejects.toThrow('не найдено');
    expect(settings.get('system.maintenance')).toBe(true);

    const empty = makeRestoreHarness(null);
    await expect(empty.service.abortRestore(backupId, ACTOR)).rejects.toThrow('не найдено');
  });

  it('после pg_restore строка копии откатилась в RUNNING → complete согласует COMPLETED и размер', async () => {
    const backupId = randomUUID();
    const dirName = await seedBackupDir(backupId); // дамп 'PGDMP' = 5 байт
    const { service, prisma, settings } = makeRestoreHarness({
      id: backupId,
      status: 'RUNNING',
      filePath: dirName,
    });
    settings.set(RESTORE_STATE_KEY, { backupId, startedAt: '2026-12-19T00:00:00Z' });
    settings.set('system.maintenance', true);

    const { data } = await service.completeRestore(backupId, ACTOR);
    expect(data).toEqual({ backupId, status: 'RESTORED' });

    expect(prisma.backup.updateMany).toHaveBeenCalledTimes(1);
    const call = prisma.backup.updateMany.mock.calls[0]?.[0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(call.where).toMatchObject({ id: backupId, status: 'RUNNING' });
    expect(call.data).toMatchObject({ status: 'COMPLETED', errorMessage: null });
    expect(call.data.fileSizeBytes).toBe(BigInt(5));
    expect(call.data.finishedAt).toBeInstanceOf(Date);
  });

  it('строка откатилась в RUNNING с filePath=null → каталог берётся из плана', async () => {
    const backupId = randomUUID();
    const dirName = await seedBackupDir(backupId); // дамп 'PGDMP' = 5 байт
    await writeRestorePlan(dataDir, {
      backupId,
      dirName,
      startedAt: '2026-12-19T00:00:00Z',
    });
    const { service, prisma, settings } = makeRestoreHarness({
      id: backupId,
      status: 'RUNNING',
      filePath: null, // путь пишется после дампа — при откате его нет
    });
    settings.set(RESTORE_STATE_KEY, { backupId, startedAt: '2026-12-19T00:00:00Z' });

    await service.completeRestore(backupId, ACTOR);

    expect(prisma.backup.updateMany).toHaveBeenCalledTimes(1);
    const call = prisma.backup.updateMany.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    expect(call.data).toMatchObject({
      status: 'COMPLETED',
      filePath: dirName,
      fileSizeBytes: BigInt(5),
    });
  });

  it('complete без отката (строка уже COMPLETED) → строку не трогаем', async () => {
    const backupId = randomUUID();
    const { service, prisma, settings } = makeRestoreHarness({
      id: backupId,
      status: 'COMPLETED',
      filePath: null,
    });
    settings.set(RESTORE_STATE_KEY, { backupId, startedAt: '2026-12-19T00:00:00Z' });

    await service.completeRestore(backupId, ACTOR);
    expect(prisma.backup.updateMany).not.toHaveBeenCalled();
  });
});

describe('BackupsService.onModuleInit (состояние restore после pg_restore)', () => {
  it('план на диске → maintenance и system.restore выставлены, мутации блокированы', async () => {
    const id = randomUUID();
    const dirName = await seedBackupDir(id);
    await writeRestorePlan(dataDir, {
      backupId: id,
      dirName,
      startedAt: '2026-12-19T00:00:00Z',
    });
    const { service, settings } = makeRestoreHarness({
      id,
      status: 'RUNNING',
      filePath: dirName,
    });

    await service.onModuleInit();

    expect(settings.get('system.maintenance')).toBe(true);
    expect(settings.get(RESTORE_STATE_KEY)).toMatchObject({ backupId: id });
    await expect(service.create({ type: 'MANUAL', actor: null })).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('без плана → состояние restore не выставляется', async () => {
    const { service, settings } = makeRestoreHarness(null);
    await service.onModuleInit();
    expect(settings.has('system.maintenance')).toBe(false);
    expect(settings.has(RESTORE_STATE_KEY)).toBe(false);
  });
});

describe('процедура restore (Electron)', () => {
  function makeManager(state = 'up') {
    const manager: RestoreManager & { stops: number; retries: number } = {
      stops: 0,
      retries: 0,
      stop: jest.fn(async () => {
        manager.stops += 1;
      }),
      retry: jest.fn(async () => {
        manager.retries += 1;
      }),
      getStatus: () => ({ state }),
    };
    return manager;
  }

  async function seedPlan(): Promise<{ backupId: string; dirName: string }> {
    const backupId = randomUUID();
    const dirName = makeDirName(backupId, new Date());
    const dir = join(dataDir, 'backups', dirName);
    await mkdir(join(dir, 'storage'), { recursive: true });
    await writeFile(join(dir, 'manifest.json'), '{}', 'utf8');
    await writeFile(join(dir, 'database.dump'), 'PGDMP', 'utf8');
    await writeFile(join(dir, 'storage', 'photo.jpg'), 'from-backup', 'utf8');
    await writeRestorePlan(dataDir, {
      backupId,
      dirName,
      startedAt: new Date().toISOString(),
    });
    return { backupId, dirName };
  }

  it('успех: стоп → restoreDb → замена storage → старт', async () => {
    const { backupId } = await seedPlan();
    // старые файлы, которые должны исчезнуть
    await mkdir(join(dataDir, 'storage'), { recursive: true });
    await writeFile(join(dataDir, 'storage', 'stale.jpg'), 'old', 'utf8');

    const manager = makeManager();
    const restoreDb = jest.fn().mockResolvedValue(undefined);

    const result = await runRestoreProcedure({
      manager,
      backupId,
      dataDir,
      env: { DATABASE_URL: 'postgresql://x' },
      deps: { restoreDb },
    });

    expect(result).toEqual({ ok: true });
    expect(manager.stops).toBe(1);
    expect(manager.retries).toBe(1);
    expect(restoreDb).toHaveBeenCalledTimes(1);
    expect(restoreDb.mock.calls[0]?.[0]).toContain('database.dump');

    expect(await readFile(join(dataDir, 'storage', 'photo.jpg'), 'utf8')).toBe('from-backup');
    await expect(stat(join(dataDir, 'storage', 'stale.jpg'))).rejects.toThrow();
  });

  it('нет плана подготовки → отказ до остановки Backend', async () => {
    const manager = makeManager();
    const restoreDb = jest.fn();
    const result = await runRestoreProcedure({
      manager,
      backupId: randomUUID(),
      dataDir,
      env: {},
      deps: { restoreDb },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('RESTORE_PREPARE_MISSING');
    expect(manager.stops).toBe(0);
    expect(restoreDb).not.toHaveBeenCalled();
  });

  it('план от другой копии → RESTORE_INVALID, Backend не останавливается', async () => {
    await seedPlan();
    const manager = makeManager();
    const result = await runRestoreProcedure({
      manager,
      backupId: randomUUID(),
      dataDir,
      env: {},
      deps: { restoreDb: jest.fn() },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('RESTORE_INVALID');
    expect(manager.stops).toBe(0);
  });

  it('сбой pg_restore → безопасная ошибка, Backend перезапускается', async () => {
    const { backupId } = await seedPlan();
    // текущий storage должен остаться нетронутым при сбое
    await mkdir(join(dataDir, 'storage'), { recursive: true });
    await writeFile(join(dataDir, 'storage', 'keep.jpg'), 'keep', 'utf8');
    const manager = makeManager();
    const result = await runRestoreProcedure({
      manager,
      backupId,
      dataDir,
      env: { DATABASE_URL: 'postgresql://admin:secret@127.0.0.1/db' },
      deps: {
        restoreDb: jest.fn(async () => {
          throw new BackupToolError('pg_restore завершился с ошибкой (код 1).');
        }),
      },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('RESTORE_DB_FAILED');
    expect(result.error?.message).toContain('pg_restore');
    expect(result.error?.message).not.toContain('secret');
    expect(manager.retries).toBe(1); // попытка вернуть Backend
    // storage не тронут
    expect(await readFile(join(dataDir, 'storage', 'keep.jpg'), 'utf8')).toBe('keep');
  });

  it('Backend не поднялся → понятная ошибка без секретов', async () => {
    const { backupId } = await seedPlan();
    const manager = makeManager('down');
    const result = await runRestoreProcedure({
      manager,
      backupId,
      dataDir,
      env: {},
      deps: { restoreDb: jest.fn().mockResolvedValue(undefined) },
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe('RESTORE_BACKEND_DOWN');
    expect(result.error?.message).toContain('Повторить');
  });
});
