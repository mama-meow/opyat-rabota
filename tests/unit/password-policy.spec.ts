import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  isStrongPasswordValue,
  PASSWORD_RULE_MESSAGE,
} from '../../src/backend/common/validators/strong-password';
import { ChangePasswordDto } from '../../src/backend/modules/auth/dto/change-password.dto';
import { ResetPasswordDto } from '../../src/backend/modules/users/dto/reset-password.dto';
import { CreateUserDto } from '../../src/backend/modules/users/dto/create-user.dto';
import { CreateFirstAdminDto } from '../../src/backend/modules/setup/dto/create-first-admin.dto';

/**
 * Парольная политика (Э9, R-D-72 / Q-SEC-02): единые правила на Backend
 * для setup первого ADMIN, создания пользователя, смены и сброса пароля;
 * без обрезки, сообщения по-русски.
 */

describe('isStrongPasswordValue', () => {
  it('принимает: ≥8, есть буква и цифра (в т.ч. кириллица)', () => {
    expect(isStrongPasswordValue('password1')).toBe(true);
    expect(isStrongPasswordValue('Пароль123')).toBe(true);
    expect(isStrongPasswordValue('abcDEF123')).toBe(true);
    expect(isStrongPasswordValue('a1'.repeat(4))).toBe(true); // ровно 8
  });

  it('отклоняет: короткие, без цифры, без буквы, пробельные, слишком длинные', () => {
    expect(isStrongPasswordValue('short1')).toBe(false); // 6 символов
    expect(isStrongPasswordValue('abcdefg')).toBe(false); // нет цифры
    expect(isStrongPasswordValue('12345678')).toBe(false); // нет буквы
    expect(isStrongPasswordValue('        ')).toBe(false); // пробелы
    expect(isStrongPasswordValue('abc1')).toBe(false); // 4
    expect(isStrongPasswordValue(`${'a1'.repeat(64)}a`)).toBe(false); // 129 символов
    expect(isStrongPasswordValue('a1'.repeat(64))).toBe(true); // ровно 128
  });

  it('отклоняет не-строки (без исключений)', () => {
    expect(isStrongPasswordValue(12345678)).toBe(false);
    expect(isStrongPasswordValue(null)).toBe(false);
    expect(isStrongPasswordValue(undefined)).toBe(false);
    expect(isStrongPasswordValue({ length: 10 })).toBe(false);
  });

  it('сообщение — по-русски', () => {
    expect(PASSWORD_RULE_MESSAGE).toContain('Пароль');
    expect(PASSWORD_RULE_MESSAGE).toContain('8');
  });
});

/** Общая проверка: пароль валиден на всех четырёх DTO. */
async function passwordErrors(password: unknown): Promise<number> {
  const results = await Promise.all([
    validate(plainToInstance(ChangePasswordDto, { currentPassword: 'x', newPassword: password })),
    validate(plainToInstance(ResetPasswordDto, { newPassword: password })),
    validate(plainToInstance(CreateUserDto, { username: 'user1', password, role: 'ADMIN' })),
    validate(
      plainToInstance(CreateFirstAdminDto, { username: 'admin1', password }),
    ),
  ]);
  return results.reduce((sum, list) => sum + list.length, 0);
}

describe('единая политика на всех DTO (R-D-72)', () => {
  it('валидный пароль проходит все четыре DTO', async () => {
    expect(await passwordErrors('Пароль123')).toBe(0);
  });

  it('невалидный пароль даёт ошибки на всех четырёх DTO', async () => {
    expect(await passwordErrors('weak')).toBe(4);
    expect(await passwordErrors('987654321')).toBe(4); // только цифры
  });

  it('текст ошибки — русский, без обрезки длинных значений', async () => {
    const dto = plainToInstance(ChangePasswordDto, {
      currentPassword: 'x',
      newPassword: 'abc',
    });
    const errors = await validate(dto);
    expect(errors[0]?.constraints?.isStrongPassword).toBe(PASSWORD_RULE_MESSAGE);

    // слишком длинный пароль отклоняется, а не обрезается
    const long = plainToInstance(ResetPasswordDto, { newPassword: 'a1'.repeat(65) });
    expect((await validate(long)).length).toBeGreaterThan(0);
  });
});
