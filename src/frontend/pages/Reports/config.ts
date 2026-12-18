import type { ReportScope, ReportType } from '@shared/types/reports';

/**
 * Конфигурация страницы отчётов (ТЗ §10, R-D-66):
 * список разделов/типов и фильтров. Скрытые в UI кнопки не защита —
 * права и допустимость фильтров проверяет Backend (400/403).
 */

export const SCOPE_OPTIONS: Array<{ value: ReportScope; label: string }> = [
  { value: 'students', label: 'Студенты' },
  { value: 'rooms', label: 'Комнаты' },
  { value: 'accommodations', label: 'Проживание' },
  { value: 'finance', label: 'Финансы' },
];

export const TYPE_OPTIONS: Record<ReportScope, Array<{ value: ReportType; label: string }>> = {
  students: [
    { value: 'all', label: 'Общий список' },
    { value: 'residents', label: 'Проживающие' },
    { value: 'archived', label: 'Архивные' },
    { value: 'groups', label: 'По группам' },
  ],
  rooms: [
    { value: 'list', label: 'Список комнат' },
    { value: 'occupancy', label: 'Занятость комнат' },
    { value: 'free', label: 'Свободные места' },
    { value: 'buildings', label: 'Состояние корпусов' },
  ],
  accommodations: [
    { value: 'checkins', label: 'Заселения' },
    { value: 'checkouts', label: 'Выселения' },
    { value: 'relocations', label: 'Переселения' },
    { value: 'studentHistory', label: 'История студента' },
  ],
  finance: [
    { value: 'charges', label: 'Начисления' },
    { value: 'payments', label: 'Платежи' },
    { value: 'debts', label: 'Задолженности' },
    { value: 'studentHistory', label: 'Финансовая история' },
    { value: 'summary', label: 'Сводный отчёт' },
  ],
};

/**
 * R-D-66: COMMANDANT — students{all,residents}, rooms{list,occupancy},
 * accommodations (все типы); finance — только ADMIN (R-D-59).
 * Проверка дублируется на Backend (403).
 */
export const COMMANDANT_TYPES: Record<ReportScope, ReportType[]> = {
  students: ['all', 'residents'],
  rooms: ['list', 'occupancy'],
  accommodations: ['checkins', 'checkouts', 'relocations', 'studentHistory'],
  finance: [],
};

/** Типы с фильтром периода dateFrom/dateTo (для остальных — 400 на Backend). */
export const PERIOD_TYPES = new Set<string>([
  'accommodations:checkins',
  'accommodations:checkouts',
  'accommodations:relocations',
  'accommodations:studentHistory',
  'finance:charges',
  'finance:payments',
  'finance:studentHistory',
  'finance:summary',
]);

/** Допустимые значения status (зеркало Backend; иначе 400). */
const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Активный',
  ARCHIVED: 'Архивный',
  AVAILABLE: 'Свободна',
  MAINTENANCE: 'На ремонте',
  CLOSED: 'Закрыта',
  POSTED: 'Проведён',
  REVERSED: 'Отменён',
  COMPLETED: 'Завершено',
  CANCELLED: 'Отменено',
};

export function statusOptions(
  scope: ReportScope,
  type: ReportType,
): Array<{ value: string; label: string }> {
  let values: string[] = [];
  if (scope === 'finance') {
    values = type === 'payments' ? ['POSTED', 'REVERSED'] : [];
  } else if (scope === 'students') {
    values =
      type === 'archived'
        ? ['ARCHIVED']
        : type === 'groups'
          ? ['ACTIVE', 'ARCHIVED']
          : ['ACTIVE', 'ARCHIVED'];
  } else if (scope === 'rooms') {
    values = type === 'buildings' ? [] : ['AVAILABLE', 'MAINTENANCE', 'CLOSED'];
  } else {
    values = type === 'relocations' ? [] : ['ACTIVE', 'COMPLETED', 'CANCELLED'];
  }
  return values.map((value) => ({ value, label: STATUS_LABELS[value] ?? value }));
}

/** Фильтр по корпусу поддерживается (зеркало Backend). */
export function usesBuilding(scope: ReportScope, type: ReportType): boolean {
  if (scope === 'rooms' || scope === 'accommodations') return true;
  return scope === 'students' && type === 'residents';
}

/** Фильтр по студенту поддерживается (studentHistory требует studentId). */
export function usesStudent(scope: ReportScope, type: ReportType): boolean {
  if (scope === 'accommodations' || scope === 'finance') return type !== 'summary';
  return false;
}

/** Заголовок отчёта для предпросмотра/экспорта. */
export function reportTitle(scope: ReportScope, type: ReportType): string {
  const scopeLabel = SCOPE_OPTIONS.find((s) => s.value === scope)?.label ?? scope;
  const typeLabel =
    TYPE_OPTIONS[scope].find((t) => t.value === type)?.label ?? String(type);
  return `${scopeLabel}: ${typeLabel}`;
}
