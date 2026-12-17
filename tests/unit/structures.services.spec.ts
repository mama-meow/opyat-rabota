import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { PrismaService } from '../../src/backend/database/prisma.service';
import type { AuditService } from '../../src/backend/modules/audit/audit.service';
import { DormitoriesService } from '../../src/backend/modules/dormitories/dormitories.service';
import { BuildingsService } from '../../src/backend/modules/buildings/buildings.service';
import { FloorsService } from '../../src/backend/modules/floors/floors.service';
import type { AuthUser } from '../../src/shared/types/auth';

/**
 * Сервисы структур (Э5): CRUD без Delete (R-D-46), unique-ограничения
 * (409), фильтры/сортировка списков (API §12–15), карта занятости (§7.5).
 * Prisma и аудит замоканы — юнит-уровень.
 */

type Mock = ReturnType<typeof jest.fn>;

interface ModelMock {
  count: Mock;
  findMany: Mock;
  findUnique: Mock;
  findFirst: Mock;
  create: Mock;
  update: Mock;
}

interface PrismaStub {
  $transaction: Mock;
  dormitory: ModelMock;
  building: ModelMock;
  floor: ModelMock;
  room: ModelMock;
  accommodation: ModelMock;
}

function makeModel(): ModelMock {
  return {
    count: jest.fn().mockResolvedValue(0),
    findMany: jest.fn().mockResolvedValue([]),
    findUnique: jest.fn().mockResolvedValue(null),
    findFirst: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makePrisma(): PrismaStub {
  const stub: PrismaStub = {
    dormitory: makeModel(),
    building: makeModel(),
    floor: makeModel(),
    room: makeModel(),
    accommodation: makeModel(),
    $transaction: jest.fn(),
  };
  stub.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') return (arg as (tx: PrismaStub) => unknown)(stub);
    return Promise.all(arg as Promise<unknown>[]);
  });
  return stub;
}

function makeAudit(log: Mock): AuditService {
  return { log, logInTx: jest.fn() } as unknown as AuditService;
}

function asPrisma(stub: PrismaStub): PrismaService {
  return stub as unknown as PrismaService;
}

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'kp5_admin',
  fullName: 'KP5 Admin',
  role: 'ADMIN',
};

const NOW = new Date('2026-12-15T10:00:00.000Z');
const DORMITORY_ID = '7c9e6d5a-1b2f-4a80-9d3e-5b6c7d8e9f00';
const BUILDING_ID = '3f1d2a5c-9b7e-4c21-8a34-1f2e3d4c5b6a';
const FLOOR_ID = '5a4b3c2d-1e0f-49a8-87b6-c5d4e3f2a1b0';

const dormitoryRow = {
  id: DORMITORY_ID,
  name: 'Общежитие №1',
  address: null,
  description: null,
  createdAt: NOW,
  updatedAt: NOW,
};

describe('dormitories (Э5): CRUD без Delete (R-D-46, API §16.4)', () => {
  it('create: создаёт общежитие, имя проверяется на уникальность, пишется аудит', async () => {
    const prisma = makePrisma();
    const log = jest.fn();
    prisma.dormitory.create.mockResolvedValue(dormitoryRow);
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(log));

    // Обрезка пробелов — работа DTO (@Transform), сервис получает чистое имя.
    const out = await service.create({ name: 'Общежитие №1' }, actor);

    expect(out.data).toEqual({
      id: DORMITORY_ID,
      name: 'Общежитие №1',
      address: null,
      description: null,
      createdAt: '2026-12-15T10:00:00.000Z',
      updatedAt: '2026-12-15T10:00:00.000Z',
    });
    expect(prisma.dormitory.findFirst).toHaveBeenCalledWith({
      where: { name: 'Общежитие №1' },
      select: { id: true },
    });
    expect(prisma.dormitory.create).toHaveBeenCalledWith({
      data: { name: 'Общежитие №1', address: null, description: null },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DORMITORY_CREATE',
        entityType: 'Dormitory',
        entityId: DORMITORY_ID,
        userId: actor.id,
      }),
    );
  });

  it('create: занятое имя → 409, запись не создаётся', async () => {
    const prisma = makePrisma();
    const log = jest.fn();
    prisma.dormitory.findFirst.mockResolvedValue({ id: 'занято' });
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(log));

    await expect(service.create({ name: 'Общежитие №1' }, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.dormitory.create).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('update: пустой DTO → 400, запросов к БД нет', async () => {
    const prisma = makePrisma();
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.update(DORMITORY_ID, {}, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dormitory.findUnique).not.toHaveBeenCalled();
    expect(prisma.dormitory.update).not.toHaveBeenCalled();
  });

  it('update: неизвестное общежитие → 404', async () => {
    const prisma = makePrisma();
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.update('00000000-0000-4000-8000-00000000ffff', { name: 'Новое' }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.dormitory.update).not.toHaveBeenCalled();
  });

  it('update: имя занято другим общежитием → 409', async () => {
    const prisma = makePrisma();
    prisma.dormitory.findUnique.mockResolvedValue(dormitoryRow);
    prisma.dormitory.findFirst.mockResolvedValue({ id: 'другое' });
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.update(DORMITORY_ID, { name: 'Занято' }, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.dormitory.update).not.toHaveBeenCalled();
  });

  it('update: успешный PATCH фиксирует previous/new values в аудите', async () => {
    const prisma = makePrisma();
    const log = jest.fn();
    prisma.dormitory.findUnique.mockResolvedValue(dormitoryRow);
    prisma.dormitory.update.mockResolvedValue({
      ...dormitoryRow,
      address: 'ул. Университетская, 1',
    });
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(log));

    const out = await service.update(
      DORMITORY_ID,
      { address: 'ул. Университетская, 1' },
      actor,
    );

    expect(out.data.address).toBe('ул. Университетская, 1');
    expect(prisma.dormitory.update).toHaveBeenCalledWith({
      where: { id: DORMITORY_ID },
      data: { address: 'ул. Университетская, 1' },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'DORMITORY_UPDATE',
        previousValues: { address: null },
        newValues: { address: 'ул. Университетская, 1' },
      }),
    );
  });

  it('list: сортировка вне белого списка → 400', async () => {
    const prisma = makePrisma();
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.list({ sort: 'address:asc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.dormitory.findMany).not.toHaveBeenCalled();
  });

  it('list: поиск уходит в where, meta считается по total', async () => {
    const prisma = makePrisma();
    prisma.dormitory.count.mockResolvedValue(3);
    prisma.dormitory.findMany.mockResolvedValue([dormitoryRow]);
    const service = new DormitoriesService(asPrisma(prisma), makeAudit(jest.fn()));

    const out = await service.list({ search: '№1', page: 1, limit: 20 });

    expect(prisma.dormitory.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { name: { contains: '№1', mode: 'insensitive' } },
        skip: 0,
        take: 20,
      }),
    );
    expect(out.meta).toEqual({ page: 1, limit: 20, total: 3, totalPages: 1 });
    expect(out.data).toHaveLength(1);
  });
});

describe('buildings (Э5): CRUD и карта занятости (API §16.5)', () => {
  const buildingRow = {
    id: BUILDING_ID,
    dormitoryId: DORMITORY_ID,
    name: 'Корпус А',
    address: null,
    status: 'ACTIVE' as const,
    description: null,
    _count: { floors: 3 },
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('create: неизвестное общежитие → 404', async () => {
    const prisma = makePrisma();
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.create({ dormitoryId: DORMITORY_ID, name: 'Корпус А' }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.building.create).not.toHaveBeenCalled();
  });

  it('create: уникальность имени ограничена одним общежитием', async () => {
    const prisma = makePrisma();
    prisma.dormitory.findUnique.mockResolvedValue({ id: DORMITORY_ID });
    prisma.building.findFirst.mockResolvedValue({ id: 'занято' });
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.create({ dormitoryId: DORMITORY_ID, name: 'Корпус А' }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.building.findFirst).toHaveBeenCalledWith({
      where: { dormitoryId: DORMITORY_ID, name: 'Корпус А' },
      select: { id: true },
    });
    expect(prisma.building.create).not.toHaveBeenCalled();
  });

  it('create: статус по умолчанию ACTIVE, floorCount берётся из счётчика этажей', async () => {
    const prisma = makePrisma();
    prisma.dormitory.findUnique.mockResolvedValue({ id: DORMITORY_ID });
    prisma.building.findFirst.mockResolvedValue(null);
    prisma.building.create.mockResolvedValue(buildingRow);
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    const out = await service.create({ dormitoryId: DORMITORY_ID, name: 'Корпус А' }, actor);

    expect(prisma.building.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          dormitoryId: DORMITORY_ID,
          name: 'Корпус А',
          address: null,
          status: 'ACTIVE',
          description: null,
        },
      }),
    );
    expect(out.data.floorCount).toBe(3);
    expect(out.data.status).toBe('ACTIVE');
  });

  it('occupancy: линейная карта этажей → комнаты с вычисленной занятостью (§7.5)', async () => {
    const prisma = makePrisma();
    prisma.building.findUnique.mockResolvedValue({ id: BUILDING_ID, name: 'Корпус А' });
    prisma.floor.findMany.mockResolvedValue([
      {
        id: FLOOR_ID,
        floorNumber: 1,
        name: 'Первый',
        rooms: [
          {
            id: 'r-10',
            number: '10',
            capacity: 4,
            condition: 'AVAILABLE',
            _count: { accommodations: 4 },
          },
          {
            id: 'r-2',
            number: '2',
            capacity: 2,
            condition: 'MAINTENANCE',
            _count: { accommodations: 1 },
          },
        ],
      },
      { id: 'f-2', floorNumber: 2, name: null, rooms: [] },
    ]);
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    const out = await service.occupancy(BUILDING_ID);

    expect(prisma.floor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { buildingId: BUILDING_ID },
        orderBy: { floorNumber: 'asc' },
      }),
    );
    expect(out.data.building).toEqual({ id: BUILDING_ID, name: 'Корпус А' });
    expect(out.data.floors).toHaveLength(2);
    const first = out.data.floors[0];
    expect(first.floorNumber).toBe(1);
    // естественная сортировка: «2» < «10»
    expect(first.rooms.map((r) => r.number)).toEqual(['2', '10']);
    expect(first.rooms[0].occupancy).toBe('PARTIALLY_OCCUPIED');
    expect(first.rooms[0].condition).toBe('MAINTENANCE');
    expect(first.rooms[1].occupancy).toBe('FULL');
    expect(out.data.floors[1].rooms).toEqual([]);
  });

  it('occupancy: неизвестный корпус → 404', async () => {
    const prisma = makePrisma();
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.occupancy('00000000-0000-4000-8000-00000000ffff'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.floor.findMany).not.toHaveBeenCalled();
  });

  it('list: некорректные фильтры → 400', async () => {
    const prisma = makePrisma();
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.list({ 'filter[status]': 'DEMOLISHED' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.list({ 'filter[dormitoryId]': 'не-uuid' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.list({ sort: 'address:asc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.building.findMany).not.toHaveBeenCalled();
  });

  it('update: пустой DTO → 400', async () => {
    const prisma = makePrisma();
    const service = new BuildingsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.update(BUILDING_ID, {}, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.building.update).not.toHaveBeenCalled();
  });
});

describe('floors (Э5): CRUD и обязательный фильтр (API §16.6)', () => {
  const floorRow = {
    id: FLOOR_ID,
    buildingId: BUILDING_ID,
    floorNumber: 3,
    name: 'Третий',
    description: null,
  };

  it('list: без filter[buildingId] → 400 (список этажей всегда в контексте корпуса)', async () => {
    const prisma = makePrisma();
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.list({})).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.list({ 'filter[buildingId]': '' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.floor.findMany).not.toHaveBeenCalled();
  });

  it('list: filter[buildingId] не-UUID → 400', async () => {
    const prisma = makePrisma();
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.list({ 'filter[buildingId]': 'abc' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('list: успешный запрос фильтрует по корпусу и возвращает meta', async () => {
    const prisma = makePrisma();
    prisma.floor.count.mockResolvedValue(1);
    prisma.floor.findMany.mockResolvedValue([floorRow]);
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    const out = await service.list({ 'filter[buildingId]': BUILDING_ID, page: 1, limit: 20 });

    expect(prisma.floor.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { buildingId: BUILDING_ID },
        orderBy: [{ floorNumber: 'asc' }],
      }),
    );
    expect(out.data[0]).toEqual(floorRow);
    expect(out.meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
  });

  it('create: неизвестный корпус → 404', async () => {
    const prisma = makePrisma();
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(
      service.create({ buildingId: BUILDING_ID, floorNumber: 3 }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.floor.create).not.toHaveBeenCalled();
  });

  it('create: дубль номера этажа в корпусе → 409', async () => {
    const prisma = makePrisma();
    const log = jest.fn();
    prisma.building.findUnique.mockResolvedValue({ id: BUILDING_ID });
    prisma.floor.findFirst.mockResolvedValue({ id: 'занято' });
    const service = new FloorsService(asPrisma(prisma), makeAudit(log));

    await expect(
      service.create({ buildingId: BUILDING_ID, floorNumber: 3 }, actor),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.floor.findFirst).toHaveBeenCalledWith({
      where: { buildingId: BUILDING_ID, floorNumber: 3 },
      select: { id: true },
    });
    expect(prisma.floor.create).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('create: успешное создание пишет аудит', async () => {
    const prisma = makePrisma();
    const log = jest.fn();
    prisma.building.findUnique.mockResolvedValue({ id: BUILDING_ID });
    prisma.floor.findFirst.mockResolvedValue(null);
    prisma.floor.create.mockResolvedValue(floorRow);
    const service = new FloorsService(asPrisma(prisma), makeAudit(log));

    const out = await service.create(
      { buildingId: BUILDING_ID, floorNumber: 3, name: 'Третий' },
      actor,
    );

    expect(out.data).toEqual(floorRow);
    expect(prisma.floor.create).toHaveBeenCalledWith({
      data: {
        buildingId: BUILDING_ID,
        floorNumber: 3,
        name: 'Третий',
        description: null,
      },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'FLOOR_CREATE', entityType: 'Floor' }),
    );
  });

  it('update: пустой DTO → 400; неизвестный этаж → 404', async () => {
    const prisma = makePrisma();
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.update(FLOOR_ID, {}, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.update('00000000-0000-4000-8000-00000000ffff', { name: 'x' }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.floor.update).not.toHaveBeenCalled();
  });

  it('update: смена номера на занятый → 409; тот же номер — без проверки дубля', async () => {
    const prisma = makePrisma();
    prisma.floor.findUnique.mockResolvedValue(floorRow);
    prisma.floor.findFirst.mockResolvedValue({ id: 'занято' });
    const service = new FloorsService(asPrisma(prisma), makeAudit(jest.fn()));

    await expect(service.update(FLOOR_ID, { floorNumber: 1 }, actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.floor.findFirst).toHaveBeenCalledWith({
      where: { buildingId: BUILDING_ID, floorNumber: 1, NOT: { id: FLOOR_ID } },
      select: { id: true },
    });
    expect(prisma.floor.update).not.toHaveBeenCalled();

    prisma.floor.findFirst.mockClear();
    prisma.floor.update.mockResolvedValue({ ...floorRow, floorNumber: 3 });
    const out = await service.update(FLOOR_ID, { floorNumber: 3 }, actor);
    expect(prisma.floor.findFirst).not.toHaveBeenCalled();
    expect(out.data.floorNumber).toBe(3);
  });
});
