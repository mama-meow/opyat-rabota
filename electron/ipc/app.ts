import { app, ipcMain, shell } from 'electron';
import type { AppInfo } from '../../src/shared/types/ipc';
import { store } from '../config';
import { getDataDir } from '../secrets';

export function registerAppIpc(isDev: boolean): void {
  ipcMain.handle('app:getInfo', (): AppInfo => {
    return {
      version: app.getVersion(),
      mode: store.get('backendMode'),
      dataDir: getDataDir(),
      isDev,
    };
  });

  ipcMain.handle('app:openExternal', async (_e, url: unknown) => {
    if (typeof url !== 'string' || !url.startsWith('https://')) return false;
    await shell.openExternal(url);
    return true;
  });
}
