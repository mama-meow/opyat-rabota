import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors } from '../../database/db-errors';
import {
  filterValue,
  hasProvidedFields,
  normalizeOptional,
  parseSortParam,
} from '../../common/utils/query';
import { computeRoomOccupancy, naturalCompare } from '../../common/utils/occupancy';
import { AuditService } from '../audit/audit.service';
import { RoomPhotosService } from './room-photos.service';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  PageMeta,
  RoomAccommodationItem,
  RoomCard,
  RoomListItem,
  RoomResident,
  RoomView,
  RoomConditionValue,
} from '../../../shared/types/structures';
import type { CreateRoomDto } from './dto/create-room.dto';
import type { UpdateRoomDto } from './dto/update-room.dto';
import type { ListRoomsQueryDto } from './dto/list-rooms.query';

/** Белый список сортировки (API §15). */
const SORTABLE_FIELDS = new Set(['number', 'capacity', 'condition']);

const VALID_CONDITIONS = new Set(['AVAILABLE', 'MAINTENANCE', 'CLOSED']);
const VALID_OCCUPANCY = new Set(['AVAILABLE', 'PARTIALLY_OCCUPIED', 'FULL']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toBaseView(row: {
  id: string;
  floorId: string;
  number: string;
  capacity: number;
  roomType: string | null;
  condition: RoomConditionValue;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    floorId: row.floorId,
    number: row.number,
    capacity: row.capacity,
    roomType: row.roomType ?? null,
    condition: row.condition,
    description: row.description ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Модуль «Комнаты» (API §16.7, этап Э5): CRUD без Delete (R-D-46).
 * Занятость НЕ хранится и не принимается в DTO (защита §7.4 ТЗ):
 * считается по активным Accommodation; до Э6 occupied = 0 — реальное
 * состояние данных, не заглушка. Список — только с filter[floorId].
 */
@Injectable()
export class RoomsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly photos: RoomPhotosService,
  ) {}

  /** GET /rooms — фильтры floorId/buildingId/condition/occupancy, search. */
  async list(query: ListRoomsQueryDto): Promise<{
    data: RoomListItem[];
    meta: PageMeta;
  }> {
    const where: Prisma.RoomWhereInput = {};

    const floorId = filterValue(query, 'floorId');
    if (floorId !== undefined && floorId !== '') {
      if (!UUID_RE.test(floorId)) {
        throw new BadRequestException('Некорректный идентификатор этажа.');
      }
      where.floorId = floorId;
    }

    const buildingId = filterValue(query, 'buildingId');
    if (buildingId !== undefined && buildingId !== '') {
      if (!UUID_RE.test(buildingId)) {
        throw new BadRequestException('Некорректный идентификатор корпуса.');
      }
      where.floor = { buildingId };
    }

    const condition = filterValue(query, 'condition');
    if (condition !== undefined && condition !== '' && !VALID_CONDITIONS.has(condition)) {
      throw new BadRequestException(
        'Некорректный фильтр состояния: ожидается AVAILABLE, MAINTENANCE или CLOSED.',
      );
    }

    const occupancyFilter = filterValue(query, 'occupancy');
    if (occupancyFilter !== undefined && occupancyFilter !== '' && !VALID_OCCUPANCY.has(occupancyFilter)) {
      throw new BadRequestException(
        'Некорректный фильтр занятости: ожидается AVAILABLE, PARTIALLY_OCCUPIED или FULL.',
      );
    }

    // Занятость фильтруется/сортируется после вычисления — комнат на этаже мало.
    const rows = await this.prisma.room.findMany({
      where,
      include: {
        _count: { select: { accommodations: { where: { status: 'ACTIVE' } } } },
      },
    });

    let items: RoomListItem[] = rows.map((row) => {
      const occupied = row._count.accommodations;
      return {
        ...toBaseView(row),
        occupancy: computeRoomOccupancy(occupied, row.capacity),
        occupiedCount: occupied,
      };
    });

    const search = query.search?.trim();
    if (search) {
      const needle = search.toLowerCase();
      items = items.filter((item) => item.number.toLowerCase().includes(needle));
    }
    if (condition) {
      items = items.filter((item) => item.condition === condition);
    }
    if (occupancyFilter) {
      items = items.filter((item) => item.occupancy === occupancyFilter);
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    if (sort) {
      const dir = sort.direction === 'desc' ? -1 : 1;
      items = [...items].sort((a, b) => {
        const av = a[sort.field as 'number' | 'capacity' | 'condition'];
        const bv = b[sort.field as 'number' | 'capacity' | 'condition'];
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
        return naturalCompare(String(av), String(bv)) * dir;
      });
    } else {
      items = [...items].sort((a, b) => naturalCompare(a.number, b.number));
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const total = items.length;
    const paged = items.slice((page - 1) * limit, page * limit);

    return {
      data: paged,
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** GET /rooms/:id — карточка: жильцы, фото, история заселений. */
  async get(id: string): Promise<{ data: RoomCard }> {
    const room = await this.prisma.room.findUnique({
      where: { id },
      include: {
        floor: { include: { building: { select: { id: true, name: true } } } },
        accommodations: {
          where: { status: 'ACTIVE' },
          include: { student: { select: { id: true, lastName: true, firstName: true, middleName: true } } },
          orderBy: { checkInDate: 'asc' },
        },
      },
    });
    if (!room) throw new NotFoundException('Комната не найдена.');

    const occupied = room.accommodations.length;
    const residents: RoomResident[] = room.accommodations.map((acc) => ({
      studentId: acc.student.id,
      fullName: [acc.student.lastName, acc.student.firstName, acc.student.middleName]
        .filter(Boolean)
        .join(' '),
      checkInDate: acc.checkInDate.toISOString().slice(0, 10),
    }));

    const recent = await this.prisma.accommodation.findMany({
      where: { roomId: id },
      include: { student: { select: { id: true, lastName: true, firstName: true, middleName: true } } },
      orderBy: { createdAt: 'desc' },
      take: 10,
    });
    const recentAccommodations: RoomAccommodationItem[] = recent.map((acc) => ({
      id: acc.id,
      studentId: acc.student.id,
      fullName: [acc.student.lastName, acc.student.firstName, acc.student.middleName]
        .filter(Boolean)
        .join(' '),
      checkInDate: acc.checkInDate.toISOString().slice(0, 10),
      checkOutDate: acc.checkOutDate ? acc.checkOutDate.toISOString().slice(0, 10) : null,
      status: acc.status,
    }));

    const photos = await this.photos.listForRoom(id);

    return {
      data: {
        ...toBaseView(room),
        floorNumber: room.floor.floorNumber,
        buildingId: room.floor.building.id,
        buildingName: room.floor.building.name,
        occupancy: computeRoomOccupancy(occupied, room.capacity),
        occupiedCount: occupied,
        residents,
        photos,
        recentAccommodations,
      },
    };
  }

  /** POST /rooms — только ADMIN (201, без вычисленной занятости — §16.7). */
  async create(dto: CreateRoomDto, actor: AuthUser): Promise<{ data: RoomView }> {
    await this.mustFloorExist(dto.floorId);
    const normalized = normalizeOptional(dto);
    await this.mustNumberFree(normalized.floorId, normalized.number);

    const row = await withDbErrors(() =>
      this.prisma.room.create({
        data: {
          floorId: normalized.floorId,
          number: normalized.number,
          capacity: normalized.capacity,
          roomType: normalized.roomType ?? null,
          condition: normalized.condition ?? 'AVAILABLE',
          description: normalized.description ?? null,
        },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'ROOM_CREATE',
      entityType: 'Room',
      entityId: row.id,
      newValues: {
        floorId: row.floorId,
        number: row.number,
        capacity: row.capacity,
        condition: row.condition,
      },
      description: 'Создание комнаты',
    });

    return {
      data: toBaseView(row),
    };
  }

  /** PATCH /rooms/:id — только ADMIN; `occupancy` не принимается (422). */
  async update(id: string, dto: UpdateRoomDto, actor: AuthUser): Promise<{ data: RoomView }> {
    if (!hasProvidedFields(dto)) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const target = await this.prisma.room.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('Комната не найдена.');

    const normalized = normalizeOptional(dto);
    const data: Prisma.RoomUpdateInput = {};
    const previousValues: Record<string, string | number | null> = {};
    const newValues: Record<string, string | number | null> = {};

    if (normalized.number !== undefined) {
      if (normalized.number !== target.number) {
        await this.mustNumberFree(target.floorId, normalized.number, id);
      }
      previousValues.number = target.number;
      newValues.number = normalized.number;
      data.number = normalized.number;
    }
    for (const field of ['capacity', 'roomType', 'condition', 'description'] as const) {
      const value = normalized[field];
      if (value === undefined) continue;
      previousValues[field] = target[field];
      newValues[field] = value;
      data[field] = value;
    }

    const row = await withDbErrors(() =>
      this.prisma.room.update({ where: { id }, data }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'ROOM_UPDATE',
      entityType: 'Room',
      entityId: id,
      previousValues,
      newValues,
      description: 'Изменение комнаты',
    });

    return {
      data: toBaseView(row),
    };
  }

  private async mustFloorExist(floorId: string): Promise<void> {
    const floor = await this.prisma.floor.findUnique({
      where: { id: floorId },
      select: { id: true },
    });
    if (!floor) throw new NotFoundException('Этаж не найден.');
  }

  private async mustNumberFree(
    floorId: string,
    number: string,
    exceptId?: string,
  ): Promise<void> {
    const existing = await this.prisma.room.findFirst({
      where: { floorId, number, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Комната №${number} уже существует на этом этаже.`);
    }
  }
}
