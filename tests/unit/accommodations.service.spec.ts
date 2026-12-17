import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { PrismaService } from '../../src/backend/database/prisma.service';
import type { AuditService } from '../../src/backend/modules/audit/audit.service';
import { AccommodationsService } from '../../src/backend/modules/accommodations/accommodations.service';
import { maxConcurrentOccupancy } from '../../src/backend/modules/accommodations/accommodation-view';
import type { AuthUser } from '../../src/shared/types/auth';

/**
 * AccommodationsService (Э6, API §16.8, ТЗ §8): порядок 8 проверок заселения
 * (дата — №8, после вместимости), переселение одной транзакцией (R-D-55),
 * выселение только с датой (R-D-53), cancel только статус (R-D-54),
 * аудит внутри транзакции (R-D-38).
 */

type Mock = ReturnType<typeof jest.fn>;

const NOW = new Date('2026-12-15T10:00:00.000Z');
const STUDENT_ID = '1f2e3d4c-5b6a-4789-8901-23456789abcd';
const ROOM_ID = '2a3b4c5d-6e7f-4890-9012-3456789abcde';
const NEW_ROOM_ID = '00000000-0000-4000-8000-000000000001';
const ACC_ID = '3b4c5d6e-7f80-4901-a012-3456789abcde';
const BUILDING_ID = '4c5d6e7f-8090-4a12-b123-456789abcdef';

/** Дата «в прошлом» — не зависит от даты запуска тестов. */
const PAST_DATE = '2020-01-01';
/** Дата «в будущем» — всегда позже сегодняшнего дня. */
const FUTURE_DATE = '2099-01-01';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'kp6_admin',
  fullName: 'KP6 Admin',
  role: 'ADMIN',
};

function accRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ACC_ID,
    studentId: STUDENT_ID,
    roomId: ROOM_ID,
    checkInDate: new Date('2020-09-01T00:00:00.000Z'),
    checkOutDate: null,
    status: 'ACTIVE',
    createdBy: actor.id,
    createdAt: NOW,
    updatedAt: NOW,
    student: { lastName: 'Иванов', firstName: 'Пётр', middleName: 'Сергеевич' },
    room: {
      number: '101',
      floor: { floorNumber: 2, building: { id: BUILDING_ID, name: 'Корпус А' } },
    },
    ...overrides,
  };
}

function roomRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: ROOM_ID,
    floorId: '5a4b3c2d-1e0f-49a8-87b6-c5d4e3f2a1b0',
    number: '101',
    capacity: 4,
    roomType: null,
    condition: 'AVAILABLE',
    description: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

interface AccPrismaStub {
  $transaction: Mock;
  $queryRaw: Mock;
  student: Record<string, Mock>;
  room: Record<string, Mock>;
  accommodation: Record<string, Mock>;
}

function setup(): {
  prisma: AccPrismaStub;
  logInTx: Mock;
  service: AccommodationsService;
} {
  const model = (): Record<string, Mock> => ({
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    update: jest.fn(),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
  });

  const prisma = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn().mockResolvedValue([{ id: ROOM_ID }]),
    student: model(),
    room: model(),
    accommodation: model(),
  } as unknown as AccPrismaStub & PrismaService;
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') return (arg as (tx: unknown) => unknown)(prisma);
    return Promise.all(arg as Promise<unknown>[]);
  });

  const logInTx = jest.fn();
  const audit = { log: jest.fn(), logInTx } as unknown as AuditService;
  const service = new AccommodationsService(prisma, audit);
  return { prisma, logInTx, service };
}

describe('accommodations (Э6): порядок проверок заселения (ТЗ §8.1)', () => {
  it('1) неизвестный студент → 404, комната ещё не проверяется', async () => {
    const { prisma, service } = setup();

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.room.findUnique).not.toHaveBeenCalled();
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('2) студент в архиве → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ARCHIVED' });

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('3) уже есть активное заселение → 409 (комната не проверяется)', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.accommodation.findFirst.mockResolvedValue({ id: 'другое' });

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.room.findUnique).not.toHaveBeenCalled();
  });

  it('4) неизвестная комната → 404', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('5–6) комната закрыта или на ремонте → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });

    prisma.room.findUnique.mockResolvedValue(roomRow({ condition: 'CLOSED' }));
    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    prisma.room.findUnique.mockResolvedValue(roomRow({ condition: 'MAINTENANCE' }));
    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('7) нет мест → 422; строка комнаты блокируется (FOR UPDATE)', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow({ capacity: 1 }));
    prisma.accommodation.findMany.mockResolvedValue([
      { checkInDate: new Date('2019-12-01T00:00:00.000Z'), checkOutDate: null },
    ]);

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('8) проверка даты идёт ПОСЛЕ вместимости: полная комната + дата в будущем → 422, а не 400', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow({ capacity: 1 }));
    prisma.accommodation.findMany.mockResolvedValue([
      { checkInDate: new Date('2019-12-01T00:00:00.000Z'), checkOutDate: null },
    ]);

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: FUTURE_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('8) дата заселения в будущем → 400 (R-D-51), комната при этом свободна', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow());

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: FUTURE_DATE }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('8) период пересекается с предыдущим завершённым проживанием → 409', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow());
    // первое findFirst — проверка активного (null), второе — конфликт периода
    prisma.accommodation.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'прошлое', status: 'COMPLETED' });

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });

  it('успех: create + аудит в транзакции + представление API', async () => {
    const { prisma, logInTx, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow());
    prisma.accommodation.create.mockResolvedValue(accRow());

    const out = await service.checkIn(
      { studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE },
      actor,
    );

    expect(out.data).toMatchObject({
      id: ACC_ID,
      studentId: STUDENT_ID,
      fullName: 'Иванов Пётр Сергеевич',
      roomId: ROOM_ID,
      roomNumber: '101',
      floorNumber: 2,
      buildingId: BUILDING_ID,
      buildingName: 'Корпус А',
      checkInDate: '2020-09-01',
      checkOutDate: null,
      status: 'ACTIVE',
    });
    expect(prisma.accommodation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          studentId: STUDENT_ID,
          roomId: ROOM_ID,
          checkInDate: new Date(`${PAST_DATE}T00:00:00.000Z`),
          status: 'ACTIVE',
          createdBy: actor.id,
        },
      }),
    );
    expect(logInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: actor.id,
        action: 'ACCOMMODATION_CHECK_IN',
        entityType: 'Accommodation',
        entityId: ACC_ID,
      }),
    );
  });

  it('последний рубеж: RAISE ROOM_CAPACITY_EXCEEDED на COMMIT → 422, а не 500', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID, status: 'ACTIVE' });
    prisma.room.findUnique.mockResolvedValue(roomRow());
    prisma.$transaction.mockRejectedValueOnce(
      Object.assign(new Error('ROOM_CAPACITY_EXCEEDED: нет мест'), { code: 'P0001' }),
    );

    await expect(
      service.checkIn({ studentId: STUDENT_ID, roomId: ROOM_ID, checkInDate: PAST_DATE }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('accommodations (Э6): выселение (ТЗ §8.2, R-D-52/53)', () => {
  it('неизвестная запись → 404', async () => {
    const { prisma, service } = setup();

    await expect(service.checkOut(ACC_ID, { checkOutDate: '2020-10-01' }, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('запись не ACTIVE → 422', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow({ status: 'COMPLETED' }));

    await expect(service.checkOut(ACC_ID, { checkOutDate: '2020-10-01' }, actor)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('дата выселения раньше заселения → 400 (R-D-52)', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow());

    await expect(service.checkOut(ACC_ID, { checkOutDate: '2020-08-31' }, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('успех: ACTIVE → COMPLETED с датой, аудит, без причины', async () => {
    const { prisma, logInTx, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow());
    prisma.accommodation.updateMany.mockResolvedValue({ count: 1 });

    const out = await service.checkOut(ACC_ID, { checkOutDate: '2020-10-01' }, actor);

    expect(out.data).toMatchObject({
      id: ACC_ID,
      status: 'COMPLETED',
      checkInDate: '2020-09-01',
      checkOutDate: '2020-10-01',
    });
    expect(prisma.accommodation.updateMany).toHaveBeenCalledWith({
      where: { id: ACC_ID, status: 'ACTIVE' },
      data: { status: 'COMPLETED', checkOutDate: new Date('2020-10-01T00:00:00.000Z') },
    });
    expect(logInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ACCOMMODATION_CHECK_OUT', entityId: ACC_ID }),
    );
  });

  it('запись успела завершиться параллельно (count = 0) → 422', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow());
    prisma.accommodation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.checkOut(ACC_ID, { checkOutDate: '2020-10-01' }, actor)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
  });
});

describe('accommodations (Э6): переселение (ТЗ §8.3, R-D-55)', () => {
  const dto = { studentId: STUDENT_ID, newRoomId: NEW_ROOM_ID, date: '2020-10-01' };

  it('неизвестный студент → 404', async () => {
    const { service } = setup();

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('нет активного проживания → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(null);

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('новая комната совпадает с текущей → 400', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow({ roomId: NEW_ROOM_ID }));

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('неизвестная новая комната → 404 (до блокировок)', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(null);

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('новая комната закрыта/на ремонте → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());

    prisma.room.findUnique.mockResolvedValue(roomRow({ condition: 'CLOSED' }));
    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);

    prisma.room.findUnique.mockResolvedValue(roomRow({ condition: 'MAINTENANCE' }));
    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('в новой комнате нет мест → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(roomRow({ id: NEW_ROOM_ID, capacity: 1 }));
    prisma.accommodation.findMany.mockResolvedValue([
      { checkInDate: new Date('2020-09-20T00:00:00.000Z'), checkOutDate: null },
    ]);

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('дата переселения в будущем → 400 (комната при этом свободна)', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(roomRow({ id: NEW_ROOM_ID }));

    await expect(
      service.relocate({ ...dto, date: FUTURE_DATE }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('date ≤ checkInDate текущего проживания (в т.ч. день заселения) → 422', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    // текущее проживание с 2020-09-01
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(roomRow({ id: NEW_ROOM_ID }));

    await expect(
      service.relocate({ ...dto, date: '2020-09-01' }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    await expect(
      service.relocate({ ...dto, date: '2020-08-15' }, actor),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('успех: старая закрывается D−1, новая открывается D, обе в одной транзакции + аудит', async () => {
    const { prisma, logInTx, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(roomRow({ id: NEW_ROOM_ID }));
    prisma.accommodation.updateMany.mockResolvedValue({ count: 1 });
    prisma.accommodation.create.mockResolvedValue(
      accRow({
        id: '4d5e6f70-8190-4b23-c234-56789abcdef0',
        roomId: NEW_ROOM_ID,
        checkInDate: new Date('2020-10-01T00:00:00.000Z'),
      }),
    );

    const out = await service.relocate(dto, actor);

    // старая запись: последний день = D − 1 (R-D-55)
    expect(prisma.accommodation.updateMany).toHaveBeenCalledWith({
      where: { id: ACC_ID, status: 'ACTIVE' },
      data: {
        status: 'COMPLETED',
        checkOutDate: new Date('2020-09-30T00:00:00.000Z'),
      },
    });
    // новая запись: первый день в новой комнате = D
    expect(prisma.accommodation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          studentId: STUDENT_ID,
          roomId: NEW_ROOM_ID,
          checkInDate: new Date('2020-10-01T00:00:00.000Z'),
          status: 'ACTIVE',
        }),
      }),
    );
    // обе комнаты заблокированы (2 × FOR UPDATE), фиксированный порядок id
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prisma.$queryRaw.mock.calls[0][1]).toBe(NEW_ROOM_ID);
    expect(prisma.$queryRaw.mock.calls[1][1]).toBe(ROOM_ID);
    // одна запись аудита, содержащая обе записи проживания
    expect(logInTx).toHaveBeenCalledTimes(1);
    expect(logInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        action: 'ACCOMMODATION_RELOCATE',
        previousValues: expect.objectContaining({ accommodationId: ACC_ID }),
        newValues: expect.objectContaining({
          accommodationId: '4d5e6f70-8190-4b23-c234-56789abcdef0',
        }),
      }),
    );
    expect(out.data.checkInDate).toBe('2020-10-01');
  });

  it('старая запись успела завершиться параллельно (count = 0) → 422, новая не создаётся', async () => {
    const { prisma, service } = setup();
    prisma.student.findUnique.mockResolvedValue({ id: STUDENT_ID });
    prisma.accommodation.findFirst.mockResolvedValue(accRow());
    prisma.room.findUnique.mockResolvedValue(roomRow({ id: NEW_ROOM_ID }));
    prisma.accommodation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.relocate(dto, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.accommodation.create).not.toHaveBeenCalled();
  });
});

describe('accommodations (Э6): отмена заселения (R-D-54)', () => {
  it('неизвестная запись → 404', async () => {
    const { prisma, service } = setup();

    await expect(service.cancel(ACC_ID, actor)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('запись не ACTIVE → 422 (повторная отмена тоже)', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow({ status: 'CANCELLED' }));

    await expect(service.cancel(ACC_ID, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(prisma.accommodation.updateMany).not.toHaveBeenCalled();
  });

  it('успех: ACTIVE → CANCELLED БЕЗ checkOutDate, аудит', async () => {
    const { prisma, logInTx, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow());
    prisma.accommodation.updateMany.mockResolvedValue({ count: 1 });

    const out = await service.cancel(ACC_ID, actor);

    expect(out.data.status).toBe('CANCELLED');
    expect(out.data.checkOutDate).toBeNull();
    expect(prisma.accommodation.updateMany).toHaveBeenCalledWith({
      where: { id: ACC_ID, status: 'ACTIVE' },
      data: { status: 'CANCELLED' },
    });
    expect(logInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ACCOMMODATION_CANCEL', entityId: ACC_ID }),
    );
  });

  it('гонка отмены (count = 0) → 422', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findUnique.mockResolvedValue(accRow());
    prisma.accommodation.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.cancel(ACC_ID, actor)).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('accommodations (Э6): список и фильтры (API §16.8)', () => {
  it('невалидный статус/UUID/сортировка → 400', async () => {
    const { service } = setup();

    await expect(service.list({ 'filter[status]': 'ZOMBIE' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[studentId]': 'не-uuid' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[roomId]': 'не-uuid' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[buildingId]': 'не-uuid' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ sort: 'passwordHash:asc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('фильтры уходят в where (статус, студент, корпус, диапазон дат)', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.findMany.mockResolvedValue([accRow()]);

    await service.list({
      'filter[status]': 'ACTIVE',
      'filter[studentId]': STUDENT_ID,
      'filter[buildingId]': BUILDING_ID,
      dateFrom: '2020-09-01',
      dateTo: '2020-09-30',
    });

    expect(prisma.accommodation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'ACTIVE',
          studentId: STUDENT_ID,
          room: { floor: { buildingId: BUILDING_ID } },
          checkInDate: {
            gte: new Date('2020-09-01T00:00:00.000Z'),
            lte: new Date('2020-09-30T00:00:00.000Z'),
          },
        },
      }),
    );
  });

  it('представление и meta; по умолчанию сортировка checkInDate:desc', async () => {
    const { prisma, service } = setup();
    prisma.accommodation.count.mockResolvedValue(3);
    prisma.accommodation.findMany.mockResolvedValue([accRow()]);

    const out = await service.list({});

    expect(out.data).toHaveLength(1);
    expect(out.data[0]).toMatchObject({
      fullName: 'Иванов Пётр Сергеевич',
      roomNumber: '101',
      buildingName: 'Корпус А',
      status: 'ACTIVE',
    });
    expect(out.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
    expect(prisma.accommodation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ checkInDate: 'desc' }, { createdAt: 'desc' }],
        skip: 0,
        take: 20,
      }),
    );
  });
});

describe('accommodations (Э6): maxConcurrentOccupancy (зеркало trg_room_capacity)', () => {
  const D = new Date('2020-09-01T00:00:00.000Z');
  const at = (days: number): Date => {
    const d = new Date(D);
    d.setUTCDate(d.getUTCDate() + days);
    return d;
  };

  it('непересекающиеся периоды не учитываются (закончились до D)', () => {
    expect(
      maxConcurrentOccupancy(
        [
          { checkInDate: at(-30), checkOutDate: at(-10) },
          { checkInDate: at(-10), checkOutDate: at(-1) },
        ],
        D,
      ),
    ).toBe(0);
  });

  it('период, накрывающий D, даёт 1; параллельные — максимум на любой точке', () => {
    expect(
      maxConcurrentOccupancy([{ checkInDate: at(-5), checkOutDate: at(10) }], D),
    ).toBe(1);
    expect(
      maxConcurrentOccupancy(
        [
          { checkInDate: at(-5), checkOutDate: at(10) },
          { checkInDate: at(2), checkOutDate: at(20) },
          { checkInDate: at(3), checkOutDate: null },
        ],
        D,
      ),
    ).toBe(3);
  });

  it('бессрочный период (checkOutDate = null) перекрывает всё после своей даты', () => {
    expect(
      maxConcurrentOccupancy([{ checkInDate: at(5), checkOutDate: null }], D),
    ).toBe(1);
  });
});
