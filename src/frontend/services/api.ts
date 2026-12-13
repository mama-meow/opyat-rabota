import type { ApiRequest, ApiResult } from '@shared/types/ipc';

/** Запрос к Backend через IPC-мост (Renderer → Main → REST). */
export function apiRequest(req: ApiRequest): Promise<ApiResult> {
  return window.dormitoryApi.request(req);
}

/** Извлечение `{ data }` из ответа Backend (в т.ч. при 503: `db=down` — это тоже данные). */
export function unwrapData<T>(result: ApiResult): T | null {
  if (!result.data || typeof result.data !== 'object') return null;
  const body = result.data as { data?: T };
  return body.data === undefined ? null : body.data;
}
