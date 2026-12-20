import { join } from 'node:path';
import {
  DUMP_FILE,
  readRestorePlan,
  restoreStorageFiles,
  validateRestorePlan,
} from '../src/shared/backup-paths';
import {
  BackupToolError,
  restoreDatabase,
  sanitizeToolOutput,
} from '../src/shared/pg-tools';
import type { RestoreResult } from '../src/shared/types/ipc';

/**
 * Процедура восстановления (ТЗ §14, R-D-71, риск R5): выполняется
 * Electron Main после prepare на Backend:
 *   1) стоп Backend → 2) pg_restore из дампа → 3) замена storage
 *   (фото комнат + документы) → 4) старт Backend и health-check.
 * Renderer не трогает ФС и процессы; план читается из `<dataDir>/backups/`.
 * Только node-модули — без импорта `electron` (доступно для unit-тестов).
 */

/** Минимальный контракт BackendManager (структурная совместимость). */
export interface RestoreManager {
  stop(): Promise<void>;
  retry(): Promise<void>;
  getStatus(): { state: string };
}

export interface RestoreOptions {
  manager: RestoreManager;
  backupId: string;
  dataDir: string;
  /** Окружение с secrets.env (DATABASE_URL и т.п.) для pg_restore. */
  env: NodeJS.ProcessEnv;
  /** Подмена шага восстановления БД (unit-тесты); по умолчанию — pg_restore. */
  deps?: {
    restoreDb?: (dumpFile: string, env: NodeJS.ProcessEnv) => Promise<void>;
  };
}

function fail(code: string, message: string): RestoreResult {
  return { ok: false, error: { code, message } };
}

/** Безопасный текст ошибки: без секретов и путей (R-D-71). */
function safeMessage(error: unknown): string {
  if (error instanceof BackupToolError) return error.message;
  if (error instanceof Error) {
    const sanitized = sanitizeToolOutput(error.message);
    if (sanitized) return sanitized;
  }
  return 'Непредвиденная ошибка при восстановлении.';
}

/** Повторный запуск Backend после сбоя (лучшая попытка вернуть сервис). */
async function restartBackend(manager: RestoreManager): Promise<void> {
  try {
    await manager.retry();
  } catch {
    /* статус отразит UI */
  }
}

export async function runRestoreProcedure(options: RestoreOptions): Promise<RestoreResult> {
  const { manager, backupId, dataDir } = options;

  const plan = await readRestorePlan(dataDir);
  if (!plan) {
    return fail(
      'RESTORE_PREPARE_MISSING',
      'Подготовка восстановления не найдена. Повторите попытку из раздела «Настройки».',
    );
  }

  let dir: string;
  try {
    dir = await validateRestorePlan(dataDir, plan, backupId);
  } catch (error) {
    return fail('RESTORE_INVALID', safeMessage(error));
  }

  // 1. Остановка Backend — замена объектов БД при живых соединениях небезопасна
  try {
    await manager.stop();
  } catch {
    /* уже остановлен */
  }

  // 2. Восстановление базы PostgreSQL из дампа
  try {
    const restoreDb = options.deps?.restoreDb ?? restoreDatabase;
    await restoreDb(join(dir, DUMP_FILE), options.env);
  } catch (error) {
    await restartBackend(manager);
    return fail('RESTORE_DB_FAILED', safeMessage(error));
  }

  // 3. Замена файлов: фотографии комнат и документы студентов
  try {
    await restoreStorageFiles(dataDir, plan.dirName);
  } catch {
    await restartBackend(manager);
    return fail(
      'RESTORE_FILES_FAILED',
      'Не удалось восстановить файлы (фотографии и документы).',
    );
  }

  // 4. Запуск Backend и проверка готовности
  try {
    await manager.retry();
  } catch {
    /* статус ниже */
  }
  if (manager.getStatus().state !== 'up') {
    return fail(
      'RESTORE_BACKEND_DOWN',
      'Backend не запустился после восстановления. Нажмите «Повторить» в шапке приложения и повторите операцию.',
    );
  }

  return { ok: true };
}
