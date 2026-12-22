import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { BackendStatus } from '../src/shared/types/ipc';
import { getBackendPort, getBackendUrl, store } from './config';
import { getDataDir, readSecrets } from './secrets';

const START_TIMEOUT_MS = 30_000;
const POLL_UP_INTERVAL_MS = 30_000;
const POLL_DOWN_INTERVAL_MS = 3_000;
const PROBE_TIMEOUT_MS = 1_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * ARCHITECTURE §5.4: health-check → при необходимости spawn Backend
 * через ELECTRON_RUN_AS_NODE → polling /health (≤30 с) → статус в Renderer.
 */
export class BackendManager {
  private child: ChildProcess | null = null;
  private status: BackendStatus = { state: 'starting', message: 'Запуск…' };
  private window: BrowserWindow | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stderrTail: string[] = [];
  private readonly spawnEnabled: boolean;
  private started = false;

  constructor(opts: { spawnEnabled: boolean }) {
    this.spawnEnabled = opts.spawnEnabled;
  }

  attachWindow(win: BrowserWindow): void {
    this.window = win;
    // синхронизировать текущее состояние (в т.ч. при перезагрузке renderer)
    win.webContents.on('did-finish-load', () => {
      win.webContents.send('backend:status', this.status);
    });
  }

  getStatus(): BackendStatus {
    return this.status;
  }

  baseUrl(): string {
    return getBackendUrl();
  }

  private setStatus(next: BackendStatus): void {
    this.status = next;
    this.window?.webContents.send('backend:status', next);
  }

  /** Первый запуск или повтор после ошибки (кнопка «Повторить»). */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.setStatus({ state: 'starting', message: 'Проверка Backend…' });

    if (await this.probe()) return;

    if (!this.spawnEnabled) {
      this.setStatus({
        state: 'down',
        message: 'Backend не запущен. Ожидание подключения…',
      });
      this.schedulePoll();
      return;
    }

    if (this.spawnBackend()) {
      const deadline = Date.now() + START_TIMEOUT_MS;
      let delay = 400;
      while (Date.now() < deadline) {
        await sleep(delay);
        delay = Math.min(Math.round(delay * 1.5), 3000);
        if (await this.probe()) return;
        if (this.child && this.child.exitCode !== null) break;
      }
    }

    if (this.status.state !== 'up' && this.status.state !== 'error') {
      this.setStatus({
        state: 'error',
        message: this.lastSpawnError(),
      });
      this.schedulePoll();
    }
  }

  retry(): Promise<void> {
    this.started = false;
    return this.start();
  }

  private lastSpawnError(): string {
    const line = [...this.stderrTail].reverse().find((l) => l.includes('[Backend]'));
    if (line) return line.replace(/^\[Backend\]\s*/, '').trim();
    const anyStderr = [...this.stderrTail].reverse().find((l) => l.trim().length > 0);
    if (anyStderr) {
      const text = anyStderr.trim();
      return text.length > 300 ? `${text.slice(0, 300)}…` : text;
    }
    if (this.child && this.child.exitCode !== null && this.child.exitCode !== 0) {
      return 'Backend завершился с ошибкой. Подробности — в журнале приложения.';
    }
    return 'Backend не отвечает. Проверьте, запущена ли служба PostgreSQL, и повторите.';
  }

  private spawnBackend(): boolean {
    const dataDir = getDataDir();
    const pidFile = join(dataDir, 'backend.pid');

    // PID-файл: защита от двойного spawn (ARCHITECTURE §5.4)
    if (existsSync(pidFile)) {
      try {
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid)) {
          return true; // уже запущен — просто ждём health
        }
      } catch {
        /* повреждённый PID-файл — пересоздаём */
      }
    }

    const appPath = process.env.DORMITORY_APP_PATH || app.getAppPath();
    const entry = join(appPath, 'dist', 'backend', 'main.js');
    if (!existsSync(entry)) {
      this.setStatus({
        state: 'error',
        message: 'Не найден файл Backend (dist/backend/main.js). Выполните сборку.',
      });
      return false;
    }

    const secrets = readSecrets(dataDir);
    const mode = store.get('backendMode');
    const port = getBackendPort();

    this.stderrTail = [];
    const child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        ...secrets,
        ELECTRON_RUN_AS_NODE: '1',
        PORT: String(port),
        HOST: mode === 'lan' ? '0.0.0.0' : '127.0.0.1',
        DORMITORY_DATA_DIR: dataDir,
        // каталог установки: резолвинг resources/fonts в PDF-экспорте (R-D-67)
        DORMITORY_APP_PATH: appPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;

    try {
      writeFileSync(pidFile, String(child.pid ?? ''), 'utf8');
    } catch {
      /* best effort */
    }

    child.stdout?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) console.log(`[backend] ${line.trim()}`);
      }
    });
    child.stderr?.on('data', (buf: Buffer) => {
      const text = buf.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        console.error(`[backend] ${line.trim()}`);
        this.stderrTail.push(line.trim());
        if (this.stderrTail.length > 20) this.stderrTail.shift();
      }
    });

    child.on('error', (err) => {
      console.error(`[electron] Не удалось запустить Backend: ${err.message}`);
      try {
        rmSync(pidFile, { force: true });
      } catch {
        /* ignore */
      }
      this.child = null;
      if (this.status.state !== 'up') {
        this.setStatus({
          state: 'error',
          message: `Не удалось запустить Backend: ${err.message}`,
        });
      }
      this.schedulePoll();
    });

    child.on('exit', (code, signal) => {
      console.log(`[electron] Backend завершён: code=${code} signal=${signal}`);
      try {
        rmSync(pidFile, { force: true });
      } catch {
        /* ignore */
      }
      this.child = null;
      if (this.status.state !== 'up') {
        // ещё не успел подняться — сообщение об ошибке
        this.setStatus({ state: 'error', message: this.lastSpawnError() });
      } else {
        this.setStatus({
          state: 'down',
          message: 'Backend неожиданно завершился. Нажмите «Повторить».',
        });
      }
      this.schedulePoll();
    });

    return true;
  }

  /** GET /api/v1/health; true — Backend готов. */
  private async probe(): Promise<boolean> {
    const url = `${this.baseUrl()}/api/v1/health`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
      const body = (await res.json()) as { data?: { status?: string; db?: string; version?: string } };
      const data = body?.data;
      if (data?.status === 'ok') {
        this.setStatus({
          state: 'up',
          db: data.db === 'up' ? 'up' : 'down',
          version: data.version,
          message:
            data.db === 'up'
              ? undefined
              : 'PostgreSQL недоступен. Запустите службу PostgreSQL и нажмите «Повторить».',
        });
        this.schedulePoll();
        return true;
      }
    } catch {
      /* нет ответа */
    }
    return false;
  }

  private schedulePoll(): void {
    if (this.timer) clearTimeout(this.timer);
    const interval =
      this.status.state === 'up' && this.status.db === 'up'
        ? POLL_UP_INTERVAL_MS
        : POLL_DOWN_INTERVAL_MS;
    this.timer = setTimeout(() => {
      void this.probe().then((ok) => {
        if (!ok && this.status.state === 'up') {
          this.setStatus({
            state: 'down',
            message: 'Связь с Backend потеряна. Нажмите «Повторить».',
          });
        }
        this.schedulePoll();
      });
    }, interval);
  }

  /** Завершение только нашего дочернего процесса (ARCHITECTURE §5.4). */
  async stop(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    const child = this.child;
    if (child && child.pid && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const timer = setTimeout(finish, 5000);
        function finish(): void {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        }
        const killer = spawn('taskkill', ['/pid', String(child.pid!), '/T', '/F'], {
          stdio: 'ignore',
        });
        killer.on('error', () => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          finish();
        });
        killer.on('exit', finish);
        child.once('exit', finish);
      });
    }
    try {
      rmSync(join(getDataDir(), 'backend.pid'), { force: true });
    } catch {
      /* ignore */
    }
  }
}
