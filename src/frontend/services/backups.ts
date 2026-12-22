import { API_PREFIX } from '@shared/constants/api';
import type {
  BackupCreateResult,
  BackupItem,
} from '@shared/types/backups';
import { request } from './auth';

const BASE = `${API_PREFIX}/backups`;

/** Резервное копирование (API §16.18): только A, проверяет Backend. */
/**
 * `request` распаковывает тело `{ data }` (services/auth.ts → unwrapData):
 * возвращается сам массив/объект. Ранее типы заявляли `{ data: … }`, из-за
 * чего страница настроек читала `undefined` и падала на `.some` (см. тест
 * tests/unit/backup-polling.spec.ts).
 */
export function fetchBackups(): Promise<BackupItem[]> {
  return request<BackupItem[]>({ method: 'GET', path: BASE });
}

/** Создание копии: 201 + RUNNING, завершение — polling GET /backups/:id. */
export function createBackup(): Promise<BackupCreateResult> {
  return request<BackupCreateResult>({ method: 'POST', path: BASE });
}

export function fetchBackup(id: string): Promise<BackupItem> {
  return request<BackupItem>({ method: 'GET', path: `${BASE}/${id}` });
}

export function deleteBackup(id: string): Promise<{ id: string }> {
  return request<{ id: string }>({ method: 'DELETE', path: `${BASE}/${id}` });
}

/** Шаг 1 restore: maintenance + план (202); далее — Electron IPC. */
export function prepareRestore(id: string): Promise<{ backupId: string; status: string }> {
  return request<{ backupId: string; status: string }>({
    method: 'POST',
    path: `${BASE}/${id}/restore`,
  });
}

/** Шаг 3 restore: снятие maintenance после успешного восстановления. */
export function completeRestore(id: string): Promise<{ backupId: string; status: string }> {
  return request<{ backupId: string; status: string }>({
    method: 'POST',
    path: `${BASE}/${id}/restore/complete`,
  });
}

/** Отмена restore (сбой или недоступность приложения): снятие maintenance. */
export function abortRestore(id: string): Promise<{ backupId: string; status: string }> {
  return request<{ backupId: string; status: string }>({
    method: 'POST',
    path: `${BASE}/${id}/restore/abort`,
  });
}
