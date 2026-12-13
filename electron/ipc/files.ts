import { dialog, ipcMain } from 'electron';
import { writeFile } from 'node:fs/promises';
import type { FileFilter, SaveFileOptions } from '../../src/shared/types/ipc';

const MAX_SAVE_BYTES = 100 * 1024 * 1024;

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
}

