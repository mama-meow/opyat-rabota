/**
 * Реализация pg-утилит вынесена в общий модуль (Э9): используется и
 * Electron Main при восстановлении. Класс PgTools — обёртка для DI.
 */
export {
  BackupToolError,
  dumpDatabase,
  resolvePgTool,
  restoreDatabase,
  sanitizeToolOutput,
  verifyDump,
} from '../../../shared/pg-tools';
import { dumpDatabase, verifyDump } from '../../../shared/pg-tools';

/** Инъекционная обёртка для BackupsService (создание и проверка копий). */
export class PgTools {
  async dump(destFile: string): Promise<void> {
    await dumpDatabase(destFile, process.env);
  }

  async verify(dumpFile: string): Promise<number> {
    return verifyDump(dumpFile, process.env);
  }
}
