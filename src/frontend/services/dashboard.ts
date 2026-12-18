import { API_PREFIX } from '@shared/constants/api';
import type {
  DashboardChartResult,
  DashboardChartType,
  DashboardRecent,
  DashboardSummary,
} from '@shared/types/dashboard';
import { request } from './auth';

/**
 * Dashboard (API §16.15, ТЗ §11, этап Э8): только агрегаты Backend,
 * без демо-чисел. Доступ A и C — проверяет Backend.
 */
export function fetchDashboardSummary(): Promise<DashboardSummary> {
  return request<DashboardSummary>({
    method: 'GET',
    path: `${API_PREFIX}/dashboard/summary`,
  });
}

/** GET /dashboard/charts — 4 графика; диапазон по умолчанию — 12 мес. */
export function fetchDashboardChart(
  chart: DashboardChartType,
  dateFrom?: string,
  dateTo?: string,
): Promise<DashboardChartResult> {
  const query: Record<string, string> = { chart };
  if (dateFrom) query.dateFrom = dateFrom;
  if (dateTo) query.dateTo = dateTo;
  return request<DashboardChartResult>({
    method: 'GET',
    path: `${API_PREFIX}/dashboard/charts`,
    query,
  });
}

/** GET /dashboard/recent — последние события (limit 1–50). */
export function fetchDashboardRecent(limit = 5): Promise<DashboardRecent> {
  return request<DashboardRecent>({
    method: 'GET',
    path: `${API_PREFIX}/dashboard/recent`,
    query: { limit },
  });
}
