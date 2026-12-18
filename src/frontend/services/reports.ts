import { API_PREFIX } from '@shared/constants/api';
import type {
  ReportExportFormat,
  ReportPreview,
  ReportQuery,
  ReportScope,
} from '@shared/types/reports';
import { ApiError, clearToken, getToken, request } from './auth';

/** Ключи фильтров, разрешённых white-list IPC экспорта (R-D-68). */
const EXPORT_QUERY_KEYS = [
  'type',
  'dateFrom',
  'dateTo',
  'buildingId',
  'status',
  'groupId',
  'studentId',
  'sort',
] as const;

/** Только заданные фильтры → query-параметры (пустые не передаются). */
export function reportQueryParams(query: ReportQuery): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of EXPORT_QUERY_KEYS) {
    const value = query[key];
    if (typeof value === 'string' && value) out[key] = value;
  }
  return out;
}

/**
 * Предпросмотр отчёта (API §16.16): `{ columns, rows, meta }`.
 * Права на типы проверяет Backend (R-D-66).
 */
export function fetchReportPreview(
  scope: ReportScope,
  query: ReportQuery,
): Promise<ReportPreview> {
  return request<ReportPreview>({
    method: 'GET',
    path: `${API_PREFIX}/reports/${scope}`,
    query: reportQueryParams(query),
  });
}

/**
 * Экспорт отчёта (R-D-68): Renderer описывает запрос → Main сам обращается
 * к Backend с токеном → save-dialog → запись. Бинарник не проходит через
 * Renderer и не передаётся через `backend:request`.
 * Возвращает путь записанного файла или `null` (отмена пользователем).
 */
export async function exportReport(
  scope: ReportScope,
  format: ReportExportFormat,
  query: ReportQuery,
): Promise<string | null> {
  const token = getToken();
  if (!token) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Сессия истекла. Войдите снова.');
  }

  const result = await window.dormitoryApi.files.exportReport({
    token,
    scope,
    format,
    query: reportQueryParams(query),
  });

  if (result.ok) return result.filePath ?? null;

  const error = result.error ?? {
    code: 'INTERNAL_ERROR',
    message: 'Не удалось сохранить отчёт.',
  };
  if (result.status === 401) {
    clearToken();
    if (window.location.hash !== '#/login') window.location.hash = '#/login';
  }
  if (error.code === 'EXPORT_CANCELED') return null;
  throw new ApiError(result.status ?? 0, error.code, error.message);
}
