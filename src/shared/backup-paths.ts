import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

/**
 * Пути и план восстановления резервных копий (ТЗ §14, Э9).
 * Общий модуль: используется Backend (подготовка/завершение restore)
 * и Electron Main (исполнение restore). Только node:fs/path — без
 * зависимостей от Nest/Electron, доступен для unit-тестов.
 */

export const DUMP_FILE = 'database.dump';
export const STORAGE_DIR = 'storage';
export const MANIFEST_FILE = 'manifest.json';
/** Внутренний файл плана restore (без секретов): пишет Backend, читает Electron. */
export const RESTORE_PLAN_FILE = '.restore-plan.json';

/** Имя папки копии: `<YYYYMMDD-HHMMSS>_<uuid>` — белый список формата. */
const DIR_NAME_RE =
  /^\d{8}-\d{6}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Каталог всех резервных копий. */
export function backupsRoot(dataDir: string): string {
  return join(dataDir, 'backups');
}

/** Имя папки новой копии (локальное время сервера). */
export function makeDirName(backupId: string, at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp =
    `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-` +
    `${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`;
  return `${stamp}_${backupId}`;
}

/**
 * Путь к папке копии: только белый список имени и строгая принадлежность
 * каталогу копий (защита от path traversal, R-D-70).
 */
export function backupDir(root: string, dirName: string): string {
  if (!DIR_NAME_RE.test(dirName)) {
    throw new Error('Недопустимое имя каталога резервной копии.');
  }
  const resolvedRoot = resolve(root);
  const resolved = resolve(join(root, dirName));
  if (resolved !== resolvedRoot && !resolved.startsWith(resolvedRoot + sep)) {
    throw new Error('Путь резервной копии находится вне каталога копий.');
  }
  return resolved;
}

/** План restore: копия + папка; содержимое без секретов. */
export interface RestorePlan {
  backupId: string;
  dirName: string;
  startedAt: string;
}

export function restorePlanPath(dataDir: string): string {
  return join(backupsRoot(dataDir), RESTORE_PLAN_FILE);
}

export async function writeRestorePlan(dataDir: string, plan: RestorePlan): Promise<void> {
  await mkdir(backupsRoot(dataDir), { recursive: true });
  await writeFile(restorePlanPath(dataDir), `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
}

export async function readRestorePlan(dataDir: string): Promise<RestorePlan | null> {
  try {
    const plan = JSON.parse(await readFile(restorePlanPath(dataDir), 'utf8')) as RestorePlan;
    if (
      typeof plan !== 'object' ||
      plan === null ||
      typeof plan.backupId !== 'string' ||
      typeof plan.dirName !== 'string'
    ) {
      return null;
    }
    return plan;
  } catch {
    return null;
  }
}

export async function removeRestorePlan(dataDir: string): Promise<void> {
  await rm(restorePlanPath(dataDir), { force: true });
}

/**
 * Проверка плана restore (Electron): копия совпадает, папка внутри
 * каталога копий, дамп и manifest на месте. Ошибки — по-русски, без путей.
 */
export async function validateRestorePlan(
  dataDir: string,
  plan: RestorePlan,
  expectedBackupId: string,
): Promise<string> {
  if (plan.backupId !== expectedBackupId) {
    throw new Error('План восстановления не соответствует выбранной копии.');
  }
  const dir = backupDir(backupsRoot(dataDir), plan.dirName);
  try {
    await stat(dir);
  } catch {
    throw new Error('Файлы резервной копии не найдены.');
  }
  try {
    await stat(join(dir, MANIFEST_FILE));
    await stat(join(dir, DUMP_FILE));
  } catch {
    throw new Error('Резервная копия повреждена: отсутствуют файлы описания или дампа.');
  }
  return dir;
}

/**
 * Замена `storage/` содержимым копии (фото комнат + документы студентов).
 * Если в копии каталога нет — текущие файлы не трогаем.
 */
export async function restoreStorageFiles(dataDir: string, dirName: string): Promise<void> {
  const source = join(backupDir(backupsRoot(dataDir), dirName), STORAGE_DIR);
  try {
    await stat(source);
  } catch {
    return;
  }
  const dest = join(dataDir, STORAGE_DIR);
  await rm(dest, { recursive: true, force: true });
  await cp(source, dest, { recursive: true, force: true });
}
