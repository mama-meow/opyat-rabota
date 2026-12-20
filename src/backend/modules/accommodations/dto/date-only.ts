import { applyDecorators } from '@nestjs/common';
import { IsDateString, Matches, registerDecorator } from 'class-validator';

/**
 * Дата строго в формате `YYYY-MM-DD` и обязательно реальная:
 * - IsDateString отсекает мусор и полные ISO-даты со временем,
 * - Matches — формат без времени (иначе `new Date(\`${v}T00:00:00Z\`)` сломался бы),
 * - isDateOnly — существование дня в месяце (ТЗ §8.1 «корректна ли дата»:
 *   `2026-02-30` не проходит, иначе был бы Invalid Date и 500).
 */
export function isRealDateOnly(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

export function IsDateOnly(message: string) {
  return applyDecorators(
    IsDateString({}, { message }),
    Matches(/^\d{4}-\d{2}-\d{2}$/, { message }),
    (target: object, propertyKey: string | symbol) => {
      registerDecorator({
        name: 'isDateOnly',
        target: target.constructor,
        propertyName: String(propertyKey),
        options: { message },
        validator: {
          validate: (value: unknown) => isRealDateOnly(value),
          defaultMessage: () => message,
        },
      });
    },
  );
}
