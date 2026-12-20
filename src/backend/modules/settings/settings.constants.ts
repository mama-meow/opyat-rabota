/**
 * Whitelist настроек (API §16.19, ТЗ §14): только перечисленные ключи
 * доступны через API; неизвестный ключ → 404. Валидация значений —
 * строгая, на Backend (R-D-69 для backup.schedule).
 */
export interface SettingDef<T> {
  key: string;
  description: string;
  /** Только чтение: PATCH отклоняется (например, системный флаг). */
  readonly?: boolean;
  defaultValue: T;
  /** Нормализация значения; null — недопустимое значение. */
  parse(value: unknown): T | null;
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface BackupSchedule {
  enabled: boolean;
  /** Ежедневное время запуска, `HH:MM` (R-D-69). */
  time: string;
}

export const SETTINGS_DEFS = [
  {
    key: 'finance.partialMonthPolicy',
    description: 'Политика неполного месяца при начислениях (R-D-62).',
    defaultValue: 'proportional',
    parse: (value: unknown): 'proportional' | 'full' | null =>
      value === 'proportional' || value === 'full' ? value : null,
  },
  {
    key: 'backup.schedule',
    description:
      'Расписание резервного копирования: вкл/выкл и время (R-D-69).',
    defaultValue: { enabled: true, time: '00:00' } satisfies BackupSchedule,
    parse: (value: unknown): BackupSchedule | null => {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
      const raw = value as Record<string, unknown>;
      if (typeof raw.enabled !== 'boolean') return null;
      if (typeof raw.time !== 'string' || !TIME_RE.test(raw.time)) return null;
      return { enabled: raw.enabled, time: raw.time };
    },
  },
  {
    key: 'system.maintenance',
    description: 'Аварийный режим обслуживания (restore): мутации блокируются.',
    readonly: true,
    defaultValue: false,
    parse: (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null),
  },
] as const satisfies ReadonlyArray<SettingDef<unknown>>;

export type SettingKey = (typeof SETTINGS_DEFS)[number]['key'];

const BY_KEY = new Map<string, SettingDef<unknown>>(
  SETTINGS_DEFS.map((def) => [def.key, def as SettingDef<unknown>]),
);

export function getSettingDef(key: string): SettingDef<unknown> | undefined {
  return BY_KEY.get(key);
}
