import { app, BrowserWindow, dialog, session, shell } from 'electron';
import { join } from 'node:path';
import { BackendManager } from './backend';
import { store } from './config';
import { ensureDatabaseReady } from './first-run';
import { registerIpc } from './ipc';
import { ensureDataDirs, ensureSecrets, getDataDir } from './secrets';

const isDev = !!process.env.DORMITORY_DEV;

let win: BrowserWindow | null = null;
let manager: BackendManager | null = null;
let quitting = false;

function getWindow(): BrowserWindow | null {
  return win;
}

function getManager(): BackendManager {
  if (!manager) throw new Error('BackendManager не инициализирован');
  return manager;
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    title: 'Dormitory Management System',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(__dirname, 'preload.js'),
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    // DORMITORY_NO_WINDOW — headless-прогон scripts/verify-stage10.mjs (Э10)
    if (!process.env.DORMITORY_NO_WINDOW) win?.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    void win.loadURL('http://127.0.0.1:5173');
  } else {
    void win.loadFile(join(app.getAppPath(), 'dist', 'frontend', 'index.html'));
  }
}

const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(async () => {
    // Каталоги и секреты первого запуска (Q-SEC-01/R-D-17, Q-OPS-04/R-D-16)
    try {
      const dataDir = getDataDir();
      ensureDataDirs(dataDir);
      ensureSecrets(dataDir);
    } catch (e) {
      dialog.showErrorBox(
        'Ошибка конфигурации',
        (e as Error).message || 'Не удалось подготовить каталог данных приложения.',
      );
      app.quit();
      return;
    }

    // Первичная инициализация PostgreSQL (Э10, R-D-75): только локальный
    // режим и prod (dev — npm-скрипты db:setup/prisma:migrate)
    if (!isDev && store.get('backendMode') === 'local') {
      const dataDir = getDataDir();
      const outcome = await ensureDatabaseReady({
        appPath: app.getAppPath(),
        dataDir,
        secretsFile: join(dataDir, 'secrets.env'),
      });
      if (outcome === 'quit') {
        app.quit();
        return;
      }
    }

    registerIpc({ isDev, getManager, getWindow });

    manager = new BackendManager({ spawnEnabled: !isDev });

    if (!isDev) {
      // CSP без удалённых источников (ARCHITECTURE §5.5)
      session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
        callback({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [
              "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'",
            ],
          },
        });
      });
    }

    createWindow();
    if (win) manager.attachWindow(win);
    void manager.start();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    // сначала корректно гасим Backend (ждём завершения child), затем выходим
    if (manager && !quitting) {
      event.preventDefault();
      quitting = true;
      void manager.stop().finally(() => app.quit());
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}
