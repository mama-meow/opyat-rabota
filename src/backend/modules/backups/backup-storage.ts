import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { backupDir, MANIFEST_FILE } from '../../../shared/backup-paths';

/**
 * Файловая часть резервных копий (ТЗ §14): папка `<dataDir>/backups/<копия>`
 * содержит `database.dump` (pg_dump -Fc) + `storage/` (фото комнат и
 * документы студентов) + `manifest.json` (конфигурация без секретов —
 * secrets.env в копию не входит, ТЗ §14). Пути и план restore — общий
 * модуль `src/shared/backup-paths.ts` (использует и Electron).
 */
export {
  backupsRoot,
  backupDir,
  DUMP_FILE,
  makeDirName,
  MANIFEST_FILE,
  STORAGE_DIR,
} from '../../../shared/backup-paths';

export interface BackupManifest {
  manifestVersion: 1;
  backupId: string;
  type: 'MANUAL' | 'AUTO';
  createdAt: string;
  appVersion: string;
  database: {
    file: string;
    format: string;
    bytes: number;
    sha256: string;
    objects: number;
  };
  storage: { files: number; bytes: number };
  /** Документировано: секреты (secrets.env) в копию не включаются (ТЗ §14). */
  secretsIncluded: false;
}

/** Рекурсивная копия `storage`; отсутствующий источник → пустой каталог. */
export async function copyStorage(source: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  try {
    await stat(source);
  } catch {
    return; // первая установка: каталога файлов ещё нет
  }
  await cp(source, dest, { recursive: true, force: true });
}

/** SHA-256 файла (hex). */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  hash.update(await readFile(filePath));
  return hash.digest('hex');
}

/** Суммарная статистика каталога: файлы и байты (рекурсивно). */
export async function measureDir(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        files += 1;
        bytes += (await stat(full)).size;
      }
    }
  };
  await walk(dir);
  return { files, bytes };
}

export async function writeManifest(dir: string, manifest: BackupManifest): Promise<void> {
  await writeFile(join(dir, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

export async function readManifest(dir: string): Promise<BackupManifest> {
  return JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8')) as BackupManifest;
}

/** Удаление папки копии (путь валидируется). Отсутствующая — не ошибка. */
export async function removeBackupDir(root: string, dirName: string): Promise<void> {
  const dir = backupDir(root, dirName);
  await rm(dir, { recursive: true, force: true });
}
