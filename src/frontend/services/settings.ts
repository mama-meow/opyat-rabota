import { API_PREFIX } from '@shared/constants/api';
import type { SettingItem } from '@shared/types/settings';
import { request } from './auth';

/**
 * Настройки (API §16.19): только чтение/изменение whitelist-ключей,
 * доступ A (проверяет Backend); валидация значений — на Backend.
 */
/**
 * `request` распаковывает тело `{ data }` (services/auth.ts → unwrapData),
 * поэтому здесь — готовый массив/объект, без вложенного `data` (иначе
 * страница читала `undefined` и падала, баг SettingsPage refetchInterval).
 */
export function fetchSettings(): Promise<SettingItem[]> {
  return request<SettingItem[]>({
    method: 'GET',
    path: `${API_PREFIX}/settings`,
  });
}

export function updateSetting(key: string, value: unknown): Promise<SettingItem> {
  return request<SettingItem>({
    method: 'PATCH',
    path: `${API_PREFIX}/settings/${encodeURIComponent(key)}`,
    body: { value },
  });
}
