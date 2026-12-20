/** Настройки системы (API §16.19, только чтение через интерфейс A). */
export interface SettingItem {
  key: string;
  value: unknown;
  description: string;
  /** ISO-время последнего изменения; null — значение по умолчанию. */
  updatedAt: string | null;
}
