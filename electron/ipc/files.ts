import { dialog, ipcMain } from 'electron';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';
import { API_PREFIX } from '../../src/shared/constants/api';
import type {
  ExportFileRequest,
  ExportFileResult,
  FileFilter,
  FileReadResult,
  SaveFileOptions,
} from '../../src/shared/types/ipc';
import type { BackendManager } from '../backend';
import { getDataDir } from '../secrets';

const MAX_SAVE_BYTES = 100 * 1024 * 1024;
const MAX_READ_BYTES = 25 * 1024 * 1024;
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 60_000;

/** White-list экспорта (R-D-68): scope/format/параметры — только эти значения. */
const EXPORT_SCOPES = new Set(['students', 'rooms', 'accommodations', 'finance']);
const EXPORT_FORMATS = new Set(['pdf', 'xlsx']);
const EXPORT_QUERY_KEYS = new Set([
  'type',
  'dateFrom',
  'dateTo',
  'buildingId',
  'status',
  'groupId',
  'studentId',
  'sort',
]);

const EXPORT_FILTERS: Record<string, Electron.FileFilter[]> = {
  pdf: [{ name: 'PDF-документ', extensions: ['pdf'] }],
  xlsx: [{ name: 'Excel-таблица', extensions: ['xlsx'] }],
};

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

export function registerFilesIpc(
  getWindow: () => Electron.BrowserWindow | null,
  getManager: () => BackendManager,
): void {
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

  /**
   * Экспорт отчёта (R-D-68, ARCHITECTURE §12, ТЗ §18.8): Renderer описывает
   * запрос → Main сам обращается к Backend с Authorization → буфер →
   * save-dialog → запись на диск. Бинарник не проходит через Renderer.
   * White-list: scope/format/ключи query; иначе — ошибка в формате API §7.
   */
  ipcMain.handle(
    'files:exportReport',
    async (_event, raw: unknown): Promise<ExportFileResult> => {
      const invalid = (message: string, status = 0): ExportFileResult => ({
        ok: false,
        status,
        error: { code: 'VALIDATION_ERROR', message },
      });

      if (!raw || typeof raw !== 'object') return invalid('Некорректный запрос экспорта.');
      const req = raw as Partial<ExportFileRequest>;
      if (
        typeof req.token !== 'string' ||
        req.token.length === 0 ||
        req.token.length > 8192 ||
        typeof req.scope !== 'string' ||
        !EXPORT_SCOPES.has(req.scope) ||
        typeof req.format !== 'string' ||
        !EXPORT_FORMATS.has(req.format)
      ) {
        return invalid('Некорректные параметры экспорта.');
      }

      const query: Record<string, string> = {};
      if (req.query !== undefined && req.query !== null) {
        if (typeof req.query !== 'object' || Array.isArray(req.query)) {
          return invalid('Некорректные параметры экспорта.');
        }
        for (const [key, value] of Object.entries(req.query)) {
          if (!EXPORT_QUERY_KEYS.has(key)) return invalid('Некорректные параметры экспорта.');
          if (typeof value !== 'string' || value.length > 200 || value.includes('\0')) {
            return invalid('Некорректные параметры экспорта.');
          }
          if (value) query[key] = value;
        }
      }

      let url: URL;
      try {
        url = new URL(`${API_PREFIX}/reports/${req.scope}/export`, getManager().baseUrl());
        const baseOrigin = new URL(getManager().baseUrl()).origin;
        if (url.origin !== baseOrigin) return invalid('Некорректный адрес Backend.');
      } catch {
        return invalid('Некорректный адрес Backend.');
      }
      url.searchParams.set('format', req.format);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);

      let res: Response;
      try {
        res = await fetch(url, {
          method: 'GET',
          headers: {
            Accept: req.format === 'pdf' ? 'application/pdf' : 'application/octet-stream',
            Authorization: `Bearer ${req.token}`,
          },
          signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
        });
      } catch {
        return {
          ok: false,
          status: 0,
          error: {
            code: 'BACKEND_UNAVAILABLE',
            message: 'Сервер недоступен. Проверьте состояние Backend и повторите попытку.',
          },
        };
      }

      if (!res.ok) {
        let code = 'INTERNAL_ERROR';
        let message = 'Не удалось сформировать отчёт.';
        try {
          const body = (await res.json()) as {
            error?: { code?: string; message?: string };
          };
          if (body?.error?.code) code = body.error.code;
          if (body?.error?.message) message = body.error.message;
        } catch {
          /* не JSON — оставляем сообщение по умолчанию */
        }
        return { ok: false, status: res.status, error: { code, message } };
      }

      const contentType = res.headers.get('content-type') ?? '';
      if (contentType.includes('application/json')) {
        return { ok: false, status: res.status, error: { code: 'INTERNAL_ERROR', message: 'Не удалось сформировать отчёт.' } };
      }

      let buffer: Buffer;
      try {
        buffer = Buffer.from(await res.arrayBuffer());
      } catch {
        return {
          ok: false,
          status: 0,
          error: { code: 'INTERNAL_ERROR', message: 'Не удалось прочитать файл отчёта.' },
        };
      }
      if (buffer.length === 0 || buffer.length > MAX_EXPORT_BYTES) {
        return { ok: false, status: res.status, error: { code: 'INTERNAL_ERROR', message: 'Файл отчёта имеет недопустимый размер.' } };
      }

      const defaultName =
        filenameFromDisposition(res.headers.get('content-disposition')) ??
        `report-${req.scope}-${new Date().toISOString().slice(0, 10)}.${req.format}`;

      const win = getWindow();
      const dialogOpts: Electron.SaveDialogOptions = {
        defaultPath: defaultName.replace(/[<>:"/\\|?*]/g, '_'),
        filters: EXPORT_FILTERS[req.format],
      };
      const result = win
        ? await dialog.showSaveDialog(win, dialogOpts)
        : await dialog.showSaveDialog(dialogOpts);
      if (result.canceled || !result.filePath) {
        return { ok: false, status: 0, error: { code: 'EXPORT_CANCELED', message: 'Сохранение отменено.' } };
      }

      try {
        await writeFile(result.filePath, buffer);
      } catch {
        return {
          ok: false,
          status: 0,
          error: { code: 'EXPORT_WRITE_FAILED', message: 'Не удалось записать файл.' },
        };
      }
      return { ok: true, filePath: result.filePath };
    },
  );
}

/** `attachment; filename="report-….pdf"` → имя файла (или null). */
function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const match = /filename="([^"]+)"/i.exec(header);
  if (!match) return null;
  const name = match[1];
  return name.length > 0 && name.length <= 255 ? name : null;
}

