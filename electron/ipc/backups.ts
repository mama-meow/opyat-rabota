import { ipcMain } from 'electron';
import type { BackendManager } from '../backend';
import { store } from '../config';
import { getDataDir, readSecrets } from '../secrets';
import { runRestoreProcedure } from '../restore';
import type { RestoreResult } from '../../src/shared/types/ipc';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * IPC восстановления (ARCHITECTURE §5.3, white-list): Renderer передаёт
 * только backupId; путь к копии Main читает из плана Backend. Разрешено
 * только в локальном режиме (LAN — нет доступа к ФС/процессам машины).
 */
export function registerBackupsIpc(getManager: () => BackendManager): void {
  ipcMain.handle('backups:restore', async (_event, raw: unknown): Promise<RestoreResult> => {
    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof (raw as { backupId?: unknown }).backupId !== 'string' ||
      !UUID_RE.test((raw as { backupId: string }).backupId)
    ) {
      return {
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: 'Некорректный идентификатор копии.' },
      };
    }

    if (store.get('backendMode') !== 'local') {
      return {
        ok: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Восстановление доступно только в локальном режиме приложения.',
        },
      };
    }

    const dataDir = getDataDir();
    const env: NodeJS.ProcessEnv = { ...process.env, ...readSecrets(dataDir) };

    try {
      return await runRestoreProcedure({
        manager: getManager(),
        backupId: (raw as { backupId: string }).backupId,
        dataDir,
        env,
      });
    } catch {
      return {
        ok: false,
        error: {
          code: 'RESTORE_ERROR',
          message: 'Восстановление прервано. Подробности — в журнале приложения.',
        },
      };
    }
  });
}
