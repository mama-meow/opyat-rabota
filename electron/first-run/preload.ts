/**
 * Preload окна-мастера первого запуска (Э10): единственный white-list
 * канал `first-run:action`. Renderer мастера не получает FS/БД/секретов.
 */
import { contextBridge, ipcRenderer } from 'electron';

export type FirstRunActionPayload =
  | { type: 'auto'; superuser: string; password: string }
  | { type: 'check' }
  | { type: 'open-instruction' }
  | { type: 'quit' };

contextBridge.exposeInMainWorld('firstRun', {
  action: (payload: FirstRunActionPayload) => ipcRenderer.invoke('first-run:action', payload),
});
