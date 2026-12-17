import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { CreateAccommodationDto } from '../../src/backend/modules/accommodations/dto/create-accommodation.dto';
import { CheckOutDto } from '../../src/backend/modules/accommodations/dto/checkout.dto';
import { RelocateDto } from '../../src/backend/modules/accommodations/dto/relocate.dto';
import { ListAccommodationsQueryDto } from '../../src/backend/modules/accommodations/dto/list-accommodations.query';

/**
 * Валидация DTO модуля accommodations (Э6, API §16.8): те же опции
 * ValidationPipe, что регистрируются в main.ts (whitelist + forbidNonWhitelisted).
 * Лишние поля (reason, status, checkOutDate в check-in) → 400; дата — строго
 * YYYY-MM-DD без времени и нереальных значений (R-D-51/52/53).
 */

const STUDENT_ID = '1f2e3d4c-5b6a-4789-8901-23456789abcd';
const ROOM_ID = '2a3b4c5d-6e7f-4890-9012-3456789abcde';

async function validateDto<T extends object>(
  metatype: new () => T,
  payload: Record<string, unknown>,
): Promise<ValidationError[]> {
  const instance = plainToInstance(metatype, payload);
  return validate(instance, { whitelist: true, forbidNonWhitelisted: true });
}

function constraintKeys(errors: ValidationError[], property: string): string[] {
  return errors
    .filter((e) => e.property === property)
    .flatMap((e) => Object.keys(e.constraints ?? {}));
}

function hasConstraint(errors: ValidationError[], property: string, name: string): boolean {
  return constraintKeys(errors, property).includes(name);
}

describe('accommodations (Э6): DTO заселения (API §16.8)', () => {
  it('CreateAccommodationDto: валидный объект проходит', async () => {
    const errors = await validateDto(CreateAccommodationDto, {
      studentId: STUDENT_ID,
      roomId: ROOM_ID,
      checkInDate: '2026-09-01',
    });
    expect(errors).toEqual([]);
  });

  it('CreateAccommodationDto: лишние поля (checkOutDate, status, reason) → ошибки', async () => {
    const base = { studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: '2026-09-01' };

    const withCheckOut = await validateDto(CreateAccommodationDto, {
      ...base,
      checkOutDate: '2026-10-01',
    });
    expect(withCheckOut.length).toBeGreaterThan(0);

    const withStatus = await validateDto(CreateAccommodationDto, { ...base, status: 'ACTIVE' });
    expect(withStatus.length).toBeGreaterThan(0);

    const withReason = await validateDto(CreateAccommodationDto, { ...base, reason: 'x' });
    expect(withReason.length).toBeGreaterThan(0);
  });

  it('CreateAccommodationDto: дата с временем и нереальная дата → ошибки', async () => {
    const base = { studentId: STUDENT_ID, roomId: ROOM_ID };

    const withTime = await validateDto(CreateAccommodationDto, {
      ...base,
      checkInDate: '2026-09-01T00:00:00.000Z',
    });
    expect(hasConstraint(withTime, 'checkInDate', 'matches')).toBe(true);

    const impossible = await validateDto(CreateAccommodationDto, {
      ...base,
      checkInDate: '2026-02-30',
    });
    expect(impossible.length).toBeGreaterThan(0);

    const garbage = await validateDto(CreateAccommodationDto, {
      ...base,
      checkInDate: 'вчера',
    });
    expect(garbage.length).toBeGreaterThan(0);
  });

  it('CreateAccommodationDto: не-UUID идентификаторы → ошибки', async () => {
    const errors = await validateDto(CreateAccommodationDto, {
      studentId: 'не-uuid',
      roomId: ROOM_ID,
      checkInDate: '2026-09-01',
    });
    expect(hasConstraint(errors, 'studentId', 'isUuid')).toBe(true);
  });
});

describe('accommodations (Э6): DTO выселения и переселения', () => {
  it('CheckOutDto: только checkOutDate (R-D-53), без причины', async () => {
    const ok = await validateDto(CheckOutDto, { checkOutDate: '2026-10-01' });
    expect(ok).toEqual([]);

    const withReason = await validateDto(CheckOutDto, {
      checkOutDate: '2026-10-01',
      reason: 'переезд',
    });
    expect(withReason.length).toBeGreaterThan(0);

    const withTime = await validateDto(CheckOutDto, { checkOutDate: '2026-10-01T12:00:00' });
    expect(hasConstraint(withTime, 'checkOutDate', 'matches')).toBe(true);
  });

  it('RelocateDto: валидный объект проходит; лишние поля и кривая дата — нет', async () => {
    const ok = await validateDto(RelocateDto, {
      studentId: STUDENT_ID,
      newRoomId: ROOM_ID,
      date: '2026-09-15',
    });
    expect(ok).toEqual([]);

    const extra = await validateDto(RelocateDto, {
      studentId: STUDENT_ID,
      newRoomId: ROOM_ID,
      date: '2026-09-15',
      checkInDate: '2026-09-01',
    });
    expect(extra.length).toBeGreaterThan(0);

    const badDate = await validateDto(RelocateDto, {
      studentId: STUDENT_ID,
      newRoomId: ROOM_ID,
      date: '15.09.2026',
    });
    expect(badDate.length).toBeGreaterThan(0);
  });
});

describe('accommodations (Э6): DTO списка (API §16.8)', () => {
  it('ListAccommodationsQueryDto: валидный запрос проходит', async () => {
    const errors = await validateDto(ListAccommodationsQueryDto, {
      page: 1,
      limit: 20,
      'filter[status]': 'ACTIVE',
      'filter[studentId]': STUDENT_ID,
      dateFrom: '2026-09-01',
      dateTo: '2026-10-01',
      sort: 'checkInDate:desc',
    });
    expect(errors).toEqual([]);
  });

  it('limit > 100, page = 0 и кривые даты → ошибки', async () => {
    const tooBig = await validateDto(ListAccommodationsQueryDto, { limit: 101 });
    expect(tooBig.length).toBeGreaterThan(0);

    const zeroPage = await validateDto(ListAccommodationsQueryDto, { page: 0 });
    expect(zeroPage.length).toBeGreaterThan(0);

    const badDate = await validateDto(ListAccommodationsQueryDto, { dateFrom: '2026-9-1' });
    expect(badDate.length).toBeGreaterThan(0);
  });

  it('обе формы фильтров проходят валидацию', async () => {
    const flat = await validateDto(ListAccommodationsQueryDto, { 'filter[roomId]': ROOM_ID });
    expect(flat).toEqual([]);

    const nested = await validateDto(ListAccommodationsQueryDto, {
      filter: { status: 'COMPLETED' },
    });
    expect(nested).toEqual([]);
  });
});
