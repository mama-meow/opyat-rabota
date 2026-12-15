import { API_PREFIX } from '@shared/constants/api';
import type { ApiRequest, ApiResult } from '@shared/types/ipc';
import type { AuthUser, LoginResult, SetupStatus, UserView } from '@shared/types/auth';
import type { PageMeta } from '@shared/types/students';
import { apiRequest, unwrapData } from './api';

const TOKEN_KEY = 'dormitory.accessToken';

let memoryToken: string | null = null;

/**
 * Токен — в памяти Renderer и sessionStorage (ARCHITECTURE §6.8),
 * не в electron-store и не на диске.
 */
export function getToken(): string | null {
  if (memoryToken) return memoryToken;
  try {
    memoryToken = sessionStorage.getItem(TOKEN_KEY);
  } catch {
    memoryToken = null;
  }
  return memoryToken;
}

export function setToken(token: string): void {
  memoryToken = token;
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* приватный режим — работаем только из памяти */
  }
}

export function clearToken(): void {
  memoryToken = null;
  try {
    sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

/** Ошибка API в едином формате `{ error: { code, message } }` (API §7). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function parseError(result: ApiResult): ApiError {
  const body = result.data as { error?: { code?: string; message?: string } } | undefined;
  return new ApiError(
    result.status,
    body?.error?.code ?? 'INTERNAL_ERROR',
    body?.error?.message ?? 'Ошибка запроса к серверу.',
  );
}

interface RequestOptions {
  /** Прикладывать Authorization (по умолчанию true). */
  auth?: boolean;
  /** Очищать токен и уходить на /login при 401 (по умолчанию true). */
  redirectOn401?: boolean;
}

/** Запрос через IPC-мост с токеном и обработкой ошибок API. */
async function sendRequest(req: ApiRequest, opts: RequestOptions = {}): Promise<ApiResult> {
  const { auth = true, redirectOn401 = true } = opts;
  const headers: Record<string, string> = { ...req.headers };
  const token = getToken();
  if (auth && token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const result = await apiRequest({ ...req, headers });

  if (result.status === 401 && auth && redirectOn401) {
    clearToken();
    if (window.location.hash !== '#/login') {
      window.location.hash = '#/login';
    }
  }
  if (!result.ok) {
    throw parseError(result);
  }
  return result;
}

/** Запрос, возвращающий `{ data }` (одиночный объект/значение). */
export async function request<T>(req: ApiRequest, opts: RequestOptions = {}): Promise<T> {
  const result = await sendRequest(req, opts);
  return unwrapData<T>(result) as T;
}

/** Запрос списка: возвращает `{ data, meta }` (пагинация API §12). */
export async function requestList<T>(
  req: ApiRequest,
  opts: RequestOptions = {},
): Promise<{ data: T[]; meta: PageMeta }> {
  const result = await sendRequest(req, opts);
  const body = result.data as { data?: T[]; meta?: PageMeta } | undefined;
  if (!body || !Array.isArray(body.data)) {
    throw new ApiError(
      result.status || 500,
      'INTERNAL_ERROR',
      'Некорректный ответ сервера (ожидался список).',
    );
  }
  return {
    data: body.data,
    meta: body.meta ?? {
      page: 1,
      limit: body.data.length,
      total: body.data.length,
      totalPages: 1,
    },
  };
}

export async function login(username: string, password: string): Promise<LoginResult> {
  const data = await request<LoginResult>(
    { method: 'POST', path: `${API_PREFIX}/auth/login`, body: { username, password } },
    { auth: false, redirectOn401: false },
  );
  setToken(data.accessToken);
  return data;
}

export function fetchMe(): Promise<AuthUser> {
  return request<AuthUser>({ method: 'GET', path: `${API_PREFIX}/auth/me` });
}

export async function logout(): Promise<void> {
  try {
    await request<{ ok: boolean }>(
      { method: 'POST', path: `${API_PREFIX}/auth/logout` },
      { redirectOn401: false },
    );
  } finally {
    clearToken();
  }
}

export function changePassword(currentPassword: string, newPassword: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>({
    method: 'POST',
    path: `${API_PREFIX}/auth/change-password`,
    body: { currentPassword, newPassword },
  });
}

export function fetchSetupStatus(): Promise<SetupStatus> {
  return request<SetupStatus>(
    { method: 'GET', path: `${API_PREFIX}/setup/status` },
    { auth: false, redirectOn401: false },
  );
}

export function createFirstAdmin(dto: {
  username: string;
  password: string;
  fullName?: string;
}): Promise<UserView> {
  return request<UserView>(
    { method: 'POST', path: `${API_PREFIX}/setup/first-admin`, body: dto },
    { auth: false, redirectOn401: false },
  );
}
