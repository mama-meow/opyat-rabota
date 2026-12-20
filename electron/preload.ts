import { contextBridge, ipcRenderer } from 'electron';
import type {
  ApiRequest,
  AppInfo,
  BackendStatus,
  DormitoryApi,
  ExportFileRequest,
  ExportFileResult,
  FileFilter,
  FileReadResult,
  RestoreResult,
  SaveFileOptions,
} from '../src/shared/types/ipc';

/**
 * White-list IPC (ARCHITECTURE §5.3): только описанные методы.
 * Запрещено: require, произвольный FS, child_process.
 */
const api: DormitoryApi = {
  request: (req: ApiRequest) => ipcRenderer.invoke('backend:request', req),
  backend: {
    getStatus: (): Promise<BackendStatus> => ipcRenderer.invoke('backend:getStatus'),
    retry: (): Promise<BackendStatus> => ipcRenderer.invoke('backend:retry'),
    onStatus: (cb: (status: BackendStatus) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: BackendStatus): void => cb(status);
      ipcRenderer.on('backend:status', listener);
      return () => ipcRenderer.removeListener('backend:status', listener);
    },
  },
  files: {
    pickDirectory: (title?: string): Promise<string | null> =>
      ipcRenderer.invoke('files:pickDirectory', title),
    pickFile: (title?: string, filters?: FileFilter[]): Promise<string | null> =>
      ipcRenderer.invoke('files:pickFile', title, filters),
    saveFile: (opts: SaveFileOptions): Promise<string | null> =>
      ipcRenderer.invoke('files:saveFile', opts),
    read: (relativePath: string): Promise<FileReadResult | null> =>
      ipcRenderer.invoke('files:read', relativePath),
    exportReport: (req: ExportFileRequest): Promise<ExportFileResult> =>
      ipcRenderer.invoke('files:exportReport', req),
  },
  app: {
    getInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:getInfo'),
    openExternal: (url: string): Promise<boolean> => ipcRenderer.invoke('app:openExternal', url),
  },
  backups: {
    restore: (backupId: string): Promise<RestoreResult> =>
      ipcRenderer.invoke('backups:restore', { backupId }),
  },
};

contextBridge.exposeInMainWorld('dormitoryApi', api);
