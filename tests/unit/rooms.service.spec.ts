import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../../src/backend/database/prisma.service';
import type { AuditService } from '../../src/backend/modules/audit/audit.service';
import type { RoomPhotosService } from '../../src/backend/modules/rooms/room-photos.service';
import { RoomsService } from '../../src/backend/modules/rooms/rooms.service';
import type { AuthUser } from '../../src/shared/types/auth';

/**
 * RoomsService (Э5, API §16.7): занятость НЕ хранится и не принимается в DTO
 * (ТЗ §7.4) — считается по активным Accommodation; unique-номер на этаже (409);
 * белые списки фильтров и сортировки; карточка комнаты с жильцами.
 */

type Mock = ReturnType<typeof jest.fn>;

const NOW = new Date('2026-12-15T10:00:00.000Z');
const FLOOR_ID = '5a4b3c2d-1e0f-49a8-87b6-c5d4e3f2a1b0';

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'kp5_admin',
  fullName: 'KP5 Admin',
  role: 'ADMIN',
};

function roomRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: '9a8b7c6d-5e4f-4321-8fed-000000000001',
    floorId: FLOOR_ID,
    number: '101',
    capacity: 4,
    roomType: null,
    condition: 'AVAILABLE',
    description: null,
    createdAt: NOW,
    updatedAt: NOW,
    _count: { accommodations: 0 },
    ...overrides,
  };
}

interface RoomsPrismaStub {
  $transaction: Mock;
  room: Record<string, Mock>;
  floor: Record<string, Mock>;
  accommodation: Record<string, Mock>;
}

function setup(): {
  prisma: RoomsPrismaStub;
  log: Mock;
  listForRoom: Mock;
  service: RoomsService;
} {
  const model = (): Record<string, Mock> => ({
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    update: jest.fn(),
  });

  const prisma = {
    $transaction: jest.fn(),
    room: model(),
    floor: model(),
    accommodation: model(),
  } as unknown as RoomsPrismaStub & PrismaService;
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') return (arg as (tx: unknown) => unknown)(prisma);
    return Promise.all(arg as Promise<unknown>[]);
  });

  const log = jest.fn();
  const audit = { log, logInTx: jest.fn() } as unknown as AuditService;
  const listForRoom = jest.fn().mockResolvedValue([]);
  const photos = { listForRoom } as unknown as RoomPhotosService;

  const service = new RoomsService(prisma, audit, photos);
  return { prisma, log, listForRoom, service };
}

describe('rooms (Э5): создание и уникальность номера (API §16.7)', () => {
  it('create: неизвестный этаж → 404, комната не создаётся', async () => {
    const { prisma, service } = setup();

    await expect(
      service.create({ floorId: FLOOR_ID, number: '101', capacity: 4 }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.room.create).not.toHaveBeenCalled();
  });

  it('create: номер уже занят на этом этаже → 409', async () => {
    const { prisma, log, service } = setup();
    prisma.floor.findUnique.mockResolvedValue({ id: FLOOR_ID });
    prisma.room.findFirst.mockResolvedValue({ id: 'занято' });

    await expect(
      service.create({ floorId: FLOOR_ID, number: '101', capacity: 4 }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.room.findFirst).toHaveBeenCalledWith({
      where: { floorId: FLOOR_ID, number: '101' },
      select: { id: true },
    });
    expect(prisma.room.create).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('create: успех → 201-объект БЕЗ вычисленной занятости (§16.7) + аудит', async () => {
    const { prisma, log, service } = setup();
    prisma.floor.findUnique.mockResolvedValue({ id: FLOOR_ID });
    prisma.room.findFirst.mockResolvedValue(null);
    prisma.room.create.mockResolvedValue(
      roomRow({ number: '101', capacity: 4, condition: 'MAINTENANCE' }),
    );

    const out = await service.create(
      { floorId: FLOOR_ID, number: '101', capacity: 4, condition: 'MAINTENANCE' },
      actor,
    );

    expect(out.data).not.toHaveProperty('occupancy');
    expect(out.data).not.toHaveProperty('occupiedCount');
    expect(out.data).toMatchObject({
      number: '101',
      capacity: 4,
      condition: 'MAINTENANCE',
      floorId: FLOOR_ID,
    });
    expect(prisma.room.create).toHaveBeenCalledWith({
      data: {
        floorId: FLOOR_ID,
        number: '101',
        capacity: 4,
        roomType: null,
        condition: 'MAINTENANCE',
        description: null,
      },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ROOM_CREATE', entityType: 'Room', userId: actor.id }),
    );
  });
});

describe('rooms (Э5): обновление (API §16.7)', () => {
  it('update: пустой DTO → 400, запросов к БД нет', async () => {
    const { prisma, service } = setup();

    await expect(service.update('9a8b7c6d-5e4f-4321-8fed-000000000001', {}, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.room.findUnique).not.toHaveBeenCalled();
    expect(prisma.room.update).not.toHaveBeenCalled();
  });

  it('update: неизвестная комната → 404', async () => {
    const { prisma, service } = setup();

    await expect(
      service.update('00000000-0000-4000-8000-00000000ffff', { capacity: 2 }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.room.update).not.toHaveBeenCalled();
  });

  it('update: смена номера на занятый → 409; тот же номер — без проверки', async () => {
    const { prisma, service } = setup();
    prisma.room.findUnique.mockResolvedValue(roomRow());
    prisma.room.findFirst.mockResolvedValue({ id: 'занято' });

    await expect(
      service.update('9a8b7c6d-5e4f-4321-8fed-000000000001', { number: '102' }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.room.findFirst).toHaveBeenCalledWith({
      where: { floorId: FLOOR_ID, number: '102', NOT: { id: '9a8b7c6d-5e4f-4321-8fed-000000000001' } },
      select: { id: true },
    });
    expect(prisma.room.update).not.toHaveBeenCalled();

    prisma.room.findFirst.mockClear();
    prisma.room.update.mockResolvedValue(roomRow({ condition: 'CLOSED' }));
    const out = await service.update(
      '9a8b7c6d-5e4f-4321-8fed-000000000001',
      { number: '101', condition: 'CLOSED' },
      actor,
    );
    expect(prisma.room.findFirst).not.toHaveBeenCalled();
    expect(out.data.condition).toBe('CLOSED');
  });

  it('update: аудит фиксирует предыдущие и новые значения', async () => {
    const { prisma, log, service } = setup();
    prisma.room.findUnique.mockResolvedValue(roomRow());
    prisma.room.update.mockResolvedValue(roomRow({ capacity: 6 }));

    await service.update('9a8b7c6d-5e4f-4321-8fed-000000000001', { capacity: 6 }, actor);

    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'ROOM_UPDATE',
        previousValues: { capacity: 4 },
        newValues: { capacity: 6 },
      }),
    );
  });
});

describe('rooms (Э5): список и вычисленная занятость (ТЗ §7.4)', () => {
  it('занятость считается из активных заселений: 0 / частично / FULL', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([
      roomRow({ id: 'r1', number: '101', capacity: 4, _count: { accommodations: 0 } }),
      roomRow({ id: 'r2', number: '102', capacity: 4, _count: { accommodations: 2 } }),
      roomRow({ id: 'r3', number: '103', capacity: 4, _count: { accommodations: 4 } }),
    ]);

    const out = await service.list({});

    expect(out.data.map((r) => [r.number, r.occupancy, r.occupiedCount])).toEqual([
      ['101', 'AVAILABLE', 0],
      ['102', 'PARTIALLY_OCCUPIED', 2],
      ['103', 'FULL', 4],
    ]);
    expect(prisma.room.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: { _count: { select: { accommodations: { where: { status: 'ACTIVE' } } } } },
      }),
    );
  });

  it('по умолчанию — естественная сортировка номеров, meta по total', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([
      roomRow({ id: 'r1', number: '110' }),
      roomRow({ id: 'r2', number: '2' }),
      roomRow({ id: 'r3', number: '102' }),
    ]);

    const out = await service.list({ page: 2, limit: 2 });

    // порядок: 2, 102, 110 → вторая страница по 2 записи — «110»
    expect(out.data.map((r) => r.number)).toEqual(['110']);
    expect(out.meta).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
  });

  it('search по номеру комнаты (регистронезависимо)', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([
      roomRow({ number: '101' }),
      roomRow({ number: '201' }),
      roomRow({ number: 'б-12' }),
    ]);

    const out = await service.list({ search: '01' });
    expect(out.data.map((r) => r.number)).toEqual(['101', '201']);
  });

  it('filter[occupancy] и filter[condition] фильтруют вычисленные значения', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([
      roomRow({ id: 'r1', number: '101', capacity: 4, condition: 'AVAILABLE', _count: { accommodations: 0 } }),
      roomRow({ id: 'r2', number: '102', capacity: 4, condition: 'MAINTENANCE', _count: { accommodations: 4 } }),
    ]);

    const full = await service.list({ 'filter[occupancy]': 'FULL' });
    expect(full.data.map((r) => r.number)).toEqual(['102']);

    const maintenance = await service.list({ 'filter[condition]': 'MAINTENANCE' });
    expect(maintenance.data.map((r) => r.number)).toEqual(['102']);

    const available = await service.list({ 'filter[condition]': 'AVAILABLE' });
    expect(available.data.map((r) => r.number)).toEqual(['101']);
  });

  it('sort=capacity:desc применяется к числовой вместимости', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([
      roomRow({ id: 'r1', number: '101', capacity: 2 }),
      roomRow({ id: 'r2', number: '102', capacity: 6 }),
      roomRow({ id: 'r3', number: '103', capacity: 4 }),
    ]);

    const out = await service.list({ sort: 'capacity:desc' });
    expect(out.data.map((r) => r.capacity)).toEqual([6, 4, 2]);
  });

  it('невалидные фильтры и сортировка → 400', async () => {
    const { service } = setup();

    await expect(service.list({ 'filter[floorId]': 'не-uuid' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[buildingId]': 'не-uuid' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[condition]': 'RENOVATION' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ 'filter[occupancy]': 'ZOMBIE' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.list({ sort: 'passwordHash:asc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    // Сортировка применяется после выборки (комнат на этаже мало), поэтому
    // проверка белого списка не блокирует запрос к БД — важно, что HTTP всё равно 400.
  });

  it('filter[floorId] уходит в where запроса', async () => {
    const { prisma, service } = setup();
    prisma.room.findMany.mockResolvedValue([roomRow()]);

    await service.list({ 'filter[floorId]': FLOOR_ID });
    expect(prisma.room.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { floorId: FLOOR_ID } }),
    );
  });
});

describe('rooms (Э5): карточка комнаты (GET /rooms/:id)', () => {
  it('неизвестная комната → 404', async () => {
    const { prisma, service } = setup();

    await expect(
      service.get('00000000-0000-4000-8000-00000000ffff'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.accommodation.findMany).not.toHaveBeenCalled();
  });

  it('карточка: жильцы, занятость, история и фото', async () => {
    const { prisma, listForRoom, service } = setup();
    prisma.room.findUnique.mockResolvedValue(
      roomRow({
        capacity: 2,
        floor: {
          floorNumber: 3,
          building: { id: 'b1', name: 'Корпус А' },
        },
        accommodations: [
          {
            student: { id: 's1', lastName: 'Иванов', firstName: 'Пётр', middleName: 'Сергеевич' },
            checkInDate: new Date('2026-01-10T00:00:00.000Z'),
          },
          {
            student: { id: 's2', lastName: 'Петрова', firstName: 'Анна', middleName: null },
            checkInDate: new Date('2026-02-01T00:00:00.000Z'),
          },
        ],
      }),
    );
    prisma.accommodation.findMany.mockResolvedValue([
      {
        id: 'a1',
        student: { id: 's3', lastName: 'Сидоров', firstName: 'Игорь', middleName: null },
        checkInDate: new Date('2025-09-01T00:00:00.000Z'),
        checkOutDate: new Date('2026-06-01T00:00:00.000Z'),
        status: 'COMPLETED',
      },
    ]);
    listForRoom.mockResolvedValue([
      {
        id: 'p1',
        roomId: '9a8b7c6d-5e4f-4321-8fed-000000000001',
        filePath: 'room-photos/9a8b7c6d-5e4f-4321-8fed-000000000001/x.png',
        originalFileName: 'x.png',
        mimeType: 'image/png',
        sizeBytes: '12',
        isMain: true,
        createdAt: NOW.toISOString(),
      },
    ]);

    const out = await service.get('9a8b7c6d-5e4f-4321-8fed-000000000001');

    expect(out.data).toMatchObject({
      number: '101',
      floorNumber: 3,
      buildingId: 'b1',
      buildingName: 'Корпус А',
      occupancy: 'FULL',
      occupiedCount: 2,
    });
    expect(out.data.residents).toEqual([
      { studentId: 's1', fullName: 'Иванов Пётр Сергеевич', checkInDate: '2026-01-10' },
      { studentId: 's2', fullName: 'Петрова Анна', checkInDate: '2026-02-01' },
    ]);
    expect(out.data.recentAccommodations).toEqual([
      {
        id: 'a1',
        studentId: 's3',
        fullName: 'Сидоров Игорь',
        checkInDate: '2025-09-01',
        checkOutDate: '2026-06-01',
        status: 'COMPLETED',
      },
    ]);
    expect(out.data.photos).toHaveLength(1);
    expect(out.data.photos[0].isMain).toBe(true);
    expect(listForRoom).toHaveBeenCalledWith('9a8b7c6d-5e4f-4321-8fed-000000000001');
  });

  it('до Э6: нет активных заселений → occupancy AVAILABLE (реальное состояние)', async () => {
    const { prisma, service } = setup();
    prisma.room.findUnique.mockResolvedValue(
      roomRow({
        floor: { floorNumber: 1, building: { id: 'b1', name: 'Корпус А' } },
        accommodations: [],
      }),
    );
    prisma.accommodation.findMany.mockResolvedValue([]);

    const out = await service.get('9a8b7c6d-5e4f-4321-8fed-000000000001');

    expect(out.data.occupancy).toBe('AVAILABLE');
    expect(out.data.occupiedCount).toBe(0);
    expect(out.data.residents).toEqual([]);
    expect(out.data.recentAccommodations).toEqual([]);
  });
});
