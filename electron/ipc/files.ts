import { dialog, ipcMain } from 'electron';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import type { FileFilter, FileReadResult, SaveFileOptions } from '../../src/shared/types/ipc';
import { getDataDir } from '../secrets';

const MAX_SAVE_BYTES = 100 * 1024 * 1024;
const MAX_READ_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
};

function saveDataBytes(data: string, encoding: 'utf8' | 'base64'): number {
  return encoding === 'base64'
    ? Math.floor((data.length * 3) / 4)
    : Buffer.byteLength(data, 'utf8');
}

function toElectronFilters(filters?: FileFilter[]): Electron.FileFilter[] | undefined {
  if (!filters || !Array.isArray(filters) || filters.length === 0) return undefined;
  return filters.slice(0, 20).map((f) => ({
    name: String(f?.name || 'Файлы'),
    extensions: (Array.isArray(f.extensions) ? f.extensions : [])
      .slice(0, 50)
      .map((e) => String(e).replace(/^\./, '').toLowerCase()),
  }));
}

export function registerFilesIpc(getWindow: () => Electron.BrowserWindow | null): void {
  ipcMain.handle('files:pickDirectory', async (_e, title: unknown) => {
    const win = getWindow();
    const opts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory'],
      title: typeof title === 'string' && title ? title.slice(0, 200) : 'Выберите каталог',
    };
    const result = win
      ? await dialog.showOpenDialog(win, opts)
      : await dialog.showOpenDialog(opts);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  ipcMain.handle(
    'files:pickFile',
    async (_e, title: unknown, filters: unknown) => {
      const win = getWindow();
      const opts: Electron.OpenDialogOptions = {
        properties: ['openFile'],
        title: typeof title === 'string' && title ? title.slice(0, 200) : 'Выберите файл',
        filters: toElectronFilters(filters as FileFilter[] | undefined),
      };
      const result = win
        ? await dialog.showOpenDialog(win, opts)
        : await dialog.showOpenDialog(opts);
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
    },
  );

  ipcMain.handle('files:saveFile', async (_e, raw: unknown) => {
    if (!raw || typeof raw !== 'object') return null;
    const opts = raw as Partial<SaveFileOptions>;
    if (typeof opts.defaultName !== 'string' || !opts.defaultName || opts.defaultName.length > 255) {
      return null;
    }
    const encoding = opts.encoding === 'base64' ? 'base64' : 'utf8';
    if (typeof opts.data !== 'string' || saveDataBytes(opts.data, encoding) > MAX_SAVE_BYTES) {
      return null;
    }

    const win = getWindow();
    const dialogOpts: Electron.SaveDialogOptions = {
      defaultPath: opts.defaultName.replace(/[<>:"/\\|?*]/g, '_'),
      filters: toElectronFilters(opts.filters),
    };
    const result = win
      ? await dialog.showSaveDialog(win, dialogOpts)
      : await dialog.showSaveDialog(dialogOpts);
    if (result.canceled || !result.filePath) return null;

    const buffer =
      encoding === 'base64' ? Buffer.from(opts.data, 'base64') : Buffer.from(opts.data, 'utf8');
    await writeFile(result.filePath, buffer);
    return result.filePath;
  });

  /**
   * Чтение файла из каталога данных `storage/` → data URL (R-D-42, Q-DOC-04).
   * White-list: только путь внутри `storage/`; абсолютные пути и «..» отклоняются.
   * Renderer не получает доступа к ФС — только результат чтения.
   */
  ipcMain.handle('files:read', async (_event, raw: unknown): Promise<FileReadResult | null> => {
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) return null;
    if (raw.includes('\\') || raw.includes('\0') || isAbsolute(raw)) return null;

    const storageRoot = resolve(getDataDir(), 'storage');
    const fullPath = resolve(storageRoot, raw);
    if (fullPath === storageRoot || !fullPath.startsWith(storageRoot + sep)) return null;

    try {
      const info = await stat(fullPath);
      if (!info.isFile() || info.size === 0 || info.size > MAX_READ_BYTES) return null;
      const buffer = await readFile(fullPath);
      const mime = MIME_BY_EXT[extname(fullPath).toLowerCase()] ?? 'application/octet-stream';
      return {
        dataUrl: `data:${mime};base64,${buffer.toString('base64')}`,
        mimeType: mime,
        sizeBytes: info.size,
      };
    } catch {
      return null;
    }
  });
}

