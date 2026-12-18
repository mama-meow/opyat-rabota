/** Форматирование финансов: рубли с двумя знаками (R-D-57, R-D-58). */

/** `1234567.89` → `1 234 567,89 ₽`. Суммы — строки Decimal, без floating point. */
export function formatRub(value: string | number): string {
  const num = typeof value === 'number' ? value : Number(value);
  if (Number.isNaN(num)) return value.toString();
  return (
    new Intl.NumberFormat('ru-RU', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(num) + ' ₽'
  );
}

/** `YYYY-MM-DD` → `DD.MM.YYYY` (таблица). */
export function formatDateRu(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  if (!y || !m || !d) return isoDate;
  return `${d}.${m}.${y}`;
}

/** Локальный сегодня (YYYY-MM-DD) для границ форм. */
export function localToday(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Текущий месяц генерации по умолчанию — завершённый (R-D-60). */
export function lastCompletedMonth(): { year: number; month: number } {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1..12
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
}
