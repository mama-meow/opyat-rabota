/**
 * Журнал действий (ТЗ §12, API §16.17) — только чтение через API.
 * Удаление и изменение записей через API отсутствуют намеренно.
 */
export interface AuditLogUserRef {
  id: string;
  username: string;
}

export interface AuditLogItem {
  id: string;
  user: AuditLogUserRef | null;
  action: string;
  entityType: string;
  entityId: string | null;
  timestamp: string;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  description: string | null;
}
