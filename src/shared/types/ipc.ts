export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiRequest {
  method: HttpMethod;
  /** Путь с ведущим слэшем, например `/api/v1/health` */
  path: string;
  body?: unknown;
  query?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
}

export interface ApiResult {
  ok: boolean;
  /** HTTP-статус Backend (0 — нет ответа) */
  status: number;
  /** Тело ответа Backend: `{ data }` или `{ error }` */
  data?: unknown;
}

export type BackendState = 'starting' | 'up' | 'down' | 'error';

export interface BackendStatus {
  state: BackendState;
  db?: 'up' | 'down';
  version?: string;
  /** Сообщение для UI, по-русски */
  message?: string;
}

export interface AppInfo {
  version: string;
  mode: 'local' | 'lan';
  dataDir: string;
  isDev: boolean;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface SaveFileOptions {
  defaultName: string;
  filters?: FileFilter[];
  data: string;
  encoding?: 'utf8' | 'base64';
}

/** Результат чтения файла из каталога storage (R-D-42): data URL. */
export interface FileReadResult {
  /** `data:<mime>;base64,…` — без прямого доступа Renderer к ФС. */
  dataUrl: string;
  mimeType: string;
  sizeBytes: number;
}

export interface DormitoryApi {
  request(req: ApiRequest): Promise<ApiResult>;
  backend: {
    getStatus(): Promise<BackendStatus>;
    retry(): Promise<BackendStatus>;
    onStatus(cb: (status: BackendStatus) => void): () => void;
  };
  files: {
    pickDirectory(title?: string): Promise<string | null>;
    pickFile(title?: string, filters?: FileFilter[]): Promise<string | null>;
    saveFile(opts: SaveFileOptions): Promise<string | null>;
    /** Чтение файла из `storage/` по относительному пути → data URL (R-D-42). */
    read(relativePath: string): Promise<FileReadResult | null>;
  };
  app: {
    getInfo(): Promise<AppInfo>;
    openExternal(url: string): Promise<boolean>;
  };
}
