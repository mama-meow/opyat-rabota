import { ipcMain } from 'electron';
import type { ApiRequest, ApiResult } from '../../src/shared/types/ipc';
import type { BackendManager } from '../backend';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const MAX_PATH_LENGTH = 2048;
const MAX_BODY_BYTES = 50 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function invalid(message: string): ApiResult {
  return { ok: false, status: 0, data: { error: { code: 'VALIDATION_ERROR', message } } };
}

export function registerBackendIpc(getManager: () => BackendManager): void {
  ipcMain.handle('backend:getStatus', () => getManager().getStatus());

  ipcMain.handle('backend:retry', async () => {
    const manager = getManager();
    await manager.retry();
    return manager.getStatus();
  });

  /**
   * Прокси REST: Renderer → Main → Backend (ARCHITECTURE §5.3).
   * Валидация аргументов — на стороне Main.
   */
  ipcMain.handle('backend:request', async (_event, raw: unknown): Promise<ApiResult> => {
    if (!raw || typeof raw !== 'object') {
      return invalid('Некорректный запрос.');
    }
    const req = raw as Partial<ApiRequest>;
    const { method, path, body, query, headers } = req;

    if (typeof method !== 'string' || !METHODS.has(method)) {
      return invalid('Недопустимый HTTP-метод.');
    }
    if (typeof path !== 'string' || !path.startsWith('/') || path.length > MAX_PATH_LENGTH) {
      return invalid('Некорректный путь запроса.');
    }

    let baseOrigin: string;
    try {
      baseOrigin = new URL(getManager().baseUrl()).origin;
    } catch {
      return invalid('Некорректный адрес Backend.');
    }

    let url: URL;
    try {
      url = new URL(path, getManager().baseUrl());
    } catch {
      return invalid('Некорректный адрес Backend.');
    }
    // path вида `//host/…` перенаправил бы запрос на чужой origin — запрещаем
    if (url.origin !== baseOrigin) {
      return invalid('Некорректный путь запроса.');
    }

    if (query && typeof query === 'object') {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        if (typeof key !== 'string' || key.length > 100) return invalid('Некорректные параметры.');
        url.searchParams.set(key, String(value));
      }
    }

    const initHeaders: Record<string, string> = { Accept: 'application/json' };
    if (headers && typeof headers === 'object') {
      const entries = Object.entries(headers);
      if (entries.length > 32) return invalid('Слишком много заголовков.');
      for (const [key, value] of entries) {
        if (typeof key !== 'string' || typeof value !== 'string' || value.length > 8192) {
          return invalid('Некорректные заголовки.');
        }
        if (!/^[A-Za-z0-9-]+$/.test(key)) return invalid('Некорректные заголовки.');
        initHeaders[key] = value;
      }
    }

    const init: RequestInit = { method, headers: initHeaders };

    if (body !== undefined && body !== null && method !== 'GET') {
      const json = JSON.stringify(body);
      if (Buffer.byteLength(json, 'utf8') > MAX_BODY_BYTES) {
        return {
          ok: false,
          status: 413,
          data: { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Тело запроса слишком большое.' } },
        };
      }
      initHeaders['Content-Type'] = 'application/json';
      init.body = json;
    }

    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const text = await res.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        /* не JSON — отдаём как есть */
      }
      return { ok: res.ok, status: res.status, data };
    } catch {
      return {
        ok: false,
        status: 0,
        data: {
          error: {
            code: 'BACKEND_UNAVAILABLE',
            message: 'Сервер недоступен. Проверьте состояние Backend и повторите попытку.',
          },
        },
      };
    }
  });
}
