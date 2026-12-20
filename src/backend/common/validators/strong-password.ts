import type { ValidationOptions } from 'class-validator';
import { registerDecorator } from 'class-validator';

/**
 * Единая парольная политика Backend (R-D-72, Q-SEC-02): 8–128 символов,
 * минимум одна буква и одна цифра; значение не обрезается — слишком
 * длинный пароль отклоняется. Сообщение — по-русски.
 * Применяется: setup первого ADMIN, создание пользователя, смена и сброс.
 */
export const PASSWORD_RULE_MESSAGE =
  'Пароль должен содержать от 8 до 128 символов, включая хотя бы одну букву и одну цифру.';

/** Буквы любого алфавита (латиница/кириллица) и любые цифры. */
function isStrongPasswordValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  if (value.length < 8 || value.length > 128) return false;
  return /\p{L}/u.test(value) && /\p{N}/u.test(value);
}

export function IsStrongPassword(validationOptions?: ValidationOptions) {
  return (object: object, propertyName: string): void => {
    registerDecorator({
      name: 'isStrongPassword',
      target: object.constructor,
      propertyName,
      constraints: [],
      options: validationOptions,
      validator: {
        validate: isStrongPasswordValue,
        defaultMessage: () => PASSWORD_RULE_MESSAGE,
      },
    });
  };
}

/** Экспортируется для unit-тестов и повторного использования. */
export { isStrongPasswordValue };
