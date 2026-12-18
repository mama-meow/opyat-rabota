import type { BrowserWindow } from 'electron';
import type { BackendManager } from '../backend';
import { registerAppIpc } from './app';
import { registerBackendIpc } from './backend';
import { registerFilesIpc } from './files';

export function registerIpc(opts: {
  isDev: boolean;
  getManager: () => BackendManager;
  getWindow: () => BrowserWindow | null;
}): void {
  registerBackendIpc(opts.getManager);
  registerFilesIpc(opts.getWindow, opts.getManager);
  registerAppIpc(opts.isDev);
}
