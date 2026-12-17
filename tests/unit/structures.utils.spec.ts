import { BadRequestException } from '@nestjs/common';
import {
  computeRoomOccupancy,
  naturalCompare,
} from '../../src/backend/common/utils/occupancy';
import {
  filterValue,
  hasProvidedFields,
  normalizeOptional,
  parseSortParam,
} from '../../src/backend/common/utils/query';

/**
 * Общие утилиты этапа Э5: занятость считается по активным Accommodation
 * (ТЗ §7.4 — значение не хранится), query-параметры списков (API §12–15).
 */

describe('structures (Э5): вычисление занятости (ТЗ §7.4)', () => {
  it('нет проживающих → AVAILABLE (до Э6 это реальное состояние)', () => {
    expect(computeRoomOccupancy(0, 4)).toBe('AVAILABLE');
    expect(computeRoomOccupancy(0, 1)).toBe('AVAILABLE');
    expect(computeRoomOccupancy(-1, 4)).toBe('AVAILABLE');
  });

  it('0 < проживающих < capacity → PARTIALLY_OCCUPIED', () => {
    expect(computeRoomOccupancy(1, 4)).toBe('PARTIALLY_OCCUPIED');
    expect(computeRoomOccupancy(3, 4)).toBe('PARTIALLY_OCCUPIED');
    expect(computeRoomOccupancy(1, 1)).toBe('FULL');
  });

  it('проживающих ≥ capacity → FULL (переполнение не превращает комнату в свободную)', () => {
    expect(computeRoomOccupancy(4, 4)).toBe('FULL');
    expect(computeRoomOccupancy(5, 4)).toBe('FULL');
    expect(computeRoomOccupancy(100, 50)).toBe('FULL');
  });

  it('состояние (condition) не участвует в занятости — это отдельное поле [D1]', () => {
    // В функцию передаётся только количество активных заселений: MAINTENANCE/CLOSED
    // хранятся в Room.condition и не маскируют занятость.
    expect(computeRoomOccupancy(2, 2)).toBe('FULL');
    expect(computeRoomOccupancy(0, 2)).toBe('AVAILABLE');
  });
});

describe('structures (Э5): естественная сортировка номеров', () => {
  it('цифры сравниваются численно: 1 < 2 < 10', () => {
    expect(['10', '2', '1'].sort(naturalCompare)).toEqual(['1', '2', '10']);
  });

  it('многозначные номера: 101 < 102 < 110', () => {
    expect(['110', '102', '101'].sort(naturalCompare)).toEqual(['101', '102', '110']);
  });

  it('регистр не важен, числа идут перед буквами', () => {
    expect(naturalCompare('a', 'B')).toBeLessThan(0);
    expect(naturalCompare('2а', '10б')).toBeLessThan(0);
  });
});

describe('structures (Э5): query-параметры списков (API §12–15)', () => {
  it('filterValue: плоская форма filter[floorId]', () => {
    expect(filterValue({ 'filter[floorId]': 'abc' }, 'floorId')).toBe('abc');
  });

  it('filterValue: вложенная форма filter: { floorId }', () => {
    expect(filterValue({ filter: { buildingId: 'b-1' } }, 'buildingId')).toBe('b-1');
  });

  it('filterValue: отсутствует или передан не строкой → undefined', () => {
    expect(filterValue({}, 'floorId')).toBeUndefined();
    expect(filterValue({ 'filter[floorId]': 42 }, 'floorId')).toBeUndefined();
    expect(filterValue({ filter: { floorId: 42 } }, 'floorId')).toBeUndefined();
    expect(filterValue({ filter: 'строка' }, 'floorId')).toBeUndefined();
  });

  it('parseSortParam: field:asc|desc и направление по умолчанию', () => {
    const allowed = new Set(['name', 'createdAt']);
    expect(parseSortParam(undefined, allowed)).toBeUndefined();
    expect(parseSortParam('name', allowed)).toEqual({ field: 'name', direction: 'asc' });
    expect(parseSortParam('name:ASC', allowed)).toEqual({ field: 'name', direction: 'asc' });
    expect(parseSortParam('createdAt:desc', allowed)).toEqual({
      field: 'createdAt',
      direction: 'desc',
    });
  });

  it('parseSortParam: поле вне белого списка → 400', () => {
    expect(() => parseSortParam('passwordHash:asc', new Set(['name']))).toThrow(
      BadRequestException,
    );
    expect(() => parseSortParam('name:sideways', new Set(['name']))).toThrow(BadRequestException);
  });

  it('normalizeOptional: пустая строка → null, прочее не трогается', () => {
    expect(normalizeOptional({ name: '', address: 'ул. Ленина', n: 0 })).toEqual({
      name: null,
      address: 'ул. Ленина',
      n: 0,
    });
  });

  it('hasProvidedFields: undefined-поля не считаются предоставленными', () => {
    expect(hasProvidedFields({})).toBe(false);
    expect(hasProvidedFields({ name: undefined })).toBe(false);
    expect(hasProvidedFields({ name: undefined, address: null })).toBe(true);
    expect(hasProvidedFields({ name: 'x' })).toBe(true);
  });
});
