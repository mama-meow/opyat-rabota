import { API_PREFIX } from '@shared/constants/api';
import type { SettingItem } from '@shared/types/settings';
import { request } from './auth';

/**
 * Настройки (API §16.19): только чтение/изменение whitelist-ключей,
 * доступ A (проверяет Backend); валидация значений — на Backend.
 */
export function fetchSettings(): Promise<{ data: SettingItem[] }> {
  return request<{ data: SettingItem[] }>({
    method: 'GET',
    path: `${API_PREFIX}/settings`,
  });
}

export function updateSetting(key: string, value: unknown): Promise<{ data: SettingItem }> {
  return request<{ data: SettingItem }>({
    method: 'PATCH',
    path: `${API_PREFIX}/settings/${encodeURIComponent(key)}`,
    body: { value },
  });
}
