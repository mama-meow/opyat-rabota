import { jest } from '@jest/globals';
import {
  isCheckViolation,
  isExclusionViolation,
  isForeignKeyViolation,
  isUniqueViolation,
  mapDbError,
  withDbErrors,
} from '../../src/backend/database/db-errors';
import { ConflictException, BadRequestException, HttpException } from '@nestjs/common';

describe('db-errors (Э2): маппинг ошибок PostgreSQL в HTTP', () => {
  it('классифицирует SQLSTATE по коду', () => {
    expect(isUniqueViolation({ code: '23505' })).toBe(true);
    expect(isExclusionViolation({ code: '23P01' })).toBe(true);
    expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
    expect(isCheckViolation({ code: '23514' })).toBe(true);
    expect(isUniqueViolation({ code: 'P0001' })).toBe(false);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
  });

  it('23505 / 23P01 / 23503 → 409', () => {
    for (const code of ['23505', '23P01', '23503']) {
      expect(() => mapDbError({ code })).toThrow(ConflictException);
    }
  });

  it('23514 → 400', () => {
    expect(() => mapDbError({ code: '23514' })).toThrow(BadRequestException);
  });

  it('P0001 с префиксом инварианта → 409 с текстом ошибки', () => {
    expect(() =>
      mapDbError({ code: 'P0001', message: 'ROOM_CAPACITY_EXCEEDED: room=x capacity=1 need=2' }),
    ).toThrow(ConflictException);
    expect(() =>
      mapDbError({ code: 'P0001', message: 'ALLOCATIONS_EXCEED_CHARGE: charge=x sum=100 effective=90' }),
    ).toThrow(ConflictException);
    const other = { code: 'P0001', message: 'какая-то другая ошибка' };
    let caught: unknown;
    try {
      mapDbError(other);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBe(other);
  });

  it('ошибки raw-запросов распознаются по тексту сообщения', () => {
    expect(() =>
      mapDbError(new Error('duplicate key value violates unique constraint "ux_charges_active_auto"')),
    ).toThrow(ConflictException);
    expect(() =>
      mapDbError(new Error('exclusion constraint "excl_accommodation_overlap" violated')),
    ).toThrow(ConflictException);
    expect(() =>
      mapDbError(new Error('violates foreign key constraint "PaymentAllocation_chargeId_studentId_fkey"')),
    ).toThrow(ConflictException);
    expect(() =>
      mapDbError(new Error('violates check constraint "ck_room_capacity_positive"')),
    ).toThrow(BadRequestException);
  });

  it('неизвестные ошибки пробрасываются без изменений', () => {
    const original = new Error('сбой сети');
    expect(() => mapDbError(original)).toThrow(original);
    expect(() => mapDbError({ code: '42P01', message: 'relation does not exist' })).toThrow();
  });

  it('withDbError: HTTP-исключения не перехватываются, БД — маппятся', async () => {
    const conflict = new ConflictException('уже есть');
    await expect(withDbErrors(() => Promise.reject(conflict))).rejects.toBe(conflict);

    await expect(withDbErrors(() => Promise.reject({ code: '23505' }))).rejects.toBeInstanceOf(
      ConflictException,
    );

    const original = new Error('прочее');
    await expect(withDbErrors(() => Promise.reject(original))).rejects.toBe(original);

    await expect(withDbErrors(() => Promise.resolve(42))).resolves.toBe(42);
  });

  it('mapDbError — всегда бросает (never), тип HttpException', () => {
    let caught: unknown;
    try {
      mapDbError({ code: '23505' });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(HttpException);
  });

  it('jest-хук не конфликтует с импортом', () => {
    expect(typeof jest.fn).toBe('function');
  });
});
