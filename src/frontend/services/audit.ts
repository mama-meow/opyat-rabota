import { API_PREFIX } from '@shared/constants/api';
import type { AuditLogItem } from '@shared/types/audit';
import type { PageMeta } from '@shared/types/students';
import { requestList } from './auth';

export interface AuditLogQuery {
  page?: number;
  limit?: number;
  action?: string;
  entityType?: string;
  entityId?: string;
  userId?: string;
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Журнал действий (API §16.17, ТЗ §12): только чтение, доступ A
 * (проверяет Backend). Изменение и удаление записей через API отсутствуют.
 *
 * Ответ Backend — `{ data, meta }`: распаковывать через `request` нельзя
 * (он вернул бы только массив и потерял meta → страница всегда пуста),
 * поэтому общий хелпер `requestList`.
 */
export function fetchAuditLogs(query: AuditLogQuery): Promise<{
  data: AuditLogItem[];
  meta: PageMeta;
}> {
  const params: Record<string, string> = {};
  if (query.page !== undefined) params.page = String(query.page);
  if (query.limit !== undefined) params.limit = String(query.limit);
  if (query.action) params['filter[action]'] = query.action;
  if (query.entityType) params['filter[entityType]'] = query.entityType;
  if (query.entityId) params['filter[entityId]'] = query.entityId;
  if (query.userId) params['filter[userId]'] = query.userId;
  if (query.dateFrom) params.dateFrom = query.dateFrom;
  if (query.dateTo) params.dateTo = query.dateTo;

  return requestList<AuditLogItem>({
    method: 'GET',
    path: `${API_PREFIX}/audit-logs`,
    query: params,
  });
}
