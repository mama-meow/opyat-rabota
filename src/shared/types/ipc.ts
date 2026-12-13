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
  };
  app: {
    getInfo(): Promise<AppInfo>;
    openExternal(url: string): Promise<boolean>;
  };
}
