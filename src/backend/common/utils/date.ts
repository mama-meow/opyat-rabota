/** Даты для Backend: форматирование @db.Date и «сегодня» (этап Э6). */

/**
 * DateTime @db.Date → `YYYY-MM-DD` без сдвига часовых поясов
 * (значения хранятся как полночь UTC).
 */
export function toIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Текущая дата в локальном часовом поясе → `YYYY-MM-DD`
 * (сравнение с датами из DTO: «сегодня» глазами пользователя).
 */
export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** `YYYY-MM-DD` + N дней (может уйти в прошлый/следующий месяц). */
export function addDaysIso(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return toIsoDate(date);
}
