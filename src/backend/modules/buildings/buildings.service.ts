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
import type { AuthUser } from '../../../shared/types/auth';
import type {
  BuildingOccupancy,
  BuildingView,
  OccupancyFloor,
  OccupancyRoom,
  PageMeta,
} from '../../../shared/types/structures';
import type { CreateBuildingDto } from './dto/create-building.dto';
import type { UpdateBuildingDto } from './dto/update-building.dto';
import type { ListBuildingsQueryDto } from './dto/list-buildings.query';

/** Белый список сортировки (API §15). */
const SORTABLE_FIELDS = new Set(['name', 'status', 'createdAt']);

const VALID_STATUSES = new Set(['ACTIVE', 'INACTIVE']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JsonSnapshot = { [key: string]: string | number | boolean | null | undefined };

type BuildingRow = Prisma.BuildingGetPayload<{
  include: { _count: { select: { floors: true } } };
}>;

function toView(row: BuildingRow): BuildingView {
  return {
    id: row.id,
    dormitoryId: row.dormitoryId,
    name: row.name,
    address: row.address ?? null,
    status: row.status,
    description: row.description ?? null,
    floorCount: row._count.floors,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Модуль «Корпуса» (API §16.5, этап Э5): CRUD без Delete (R-D-46);
 * карта занятости GET /buildings/:id/occupancy — вычисление по активным
 * Accommodation (занятость не хранится, ТЗ §7.4); до Э6 occupied = 0 —
 * реальное состояние данных.
 */
@Injectable()
export class BuildingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /buildings — пагинация, фильтры dormitoryId/status, поиск, сортировка. */
  async list(query: ListBuildingsQueryDto): Promise<{
    data: BuildingView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.BuildingWhereInput = {};

    const dormitoryId = filterValue(query, 'dormitoryId');
    if (dormitoryId !== undefined && dormitoryId !== '') {
      if (!UUID_RE.test(dormitoryId)) {
        throw new BadRequestException('Некорректный идентификатор общежития.');
      }
      where.dormitoryId = dormitoryId;
    }

    const status = filterValue(query, 'status');
    if (status !== undefined && status !== '') {
      if (!VALID_STATUSES.has(status)) {
        throw new BadRequestException('Некорректный фильтр статуса: ожидается ACTIVE или INACTIVE.');
      }
      where.status = status as 'ACTIVE' | 'INACTIVE';
    }

    const search = query.search?.trim();
    if (search) where.name = { contains: search, mode: 'insensitive' };

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.BuildingOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction }]
      : [{ createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.building.count({ where }),
      this.prisma.building.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        include: { _count: { select: { floors: true } } },
      }),
    ]);

    return {
      data: rows.map(toView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /buildings/:id — карточка (этажи запрашиваются отдельно, §16.6). */
  async get(id: string): Promise<{ data: BuildingView }> {
    const row = await this.prisma.building.findUnique({
      where: { id },
      include: { _count: { select: { floors: true } } },
    });
    if (!row) throw new NotFoundException('Корпус не найден.');
    return { data: toView(row) };
  }

  /** GET /buildings/:id/occupancy — линейная карта этажей→комнат (§7.5 ТЗ). */
  async occupancy(id: string): Promise<{ data: BuildingOccupancy }> {
    const building = await this.prisma.building.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!building) throw new NotFoundException('Корпус не найден.');

    const floors = await this.prisma.floor.findMany({
      where: { buildingId: id },
      orderBy: { floorNumber: 'asc' },
      include: {
        rooms: {
          include: { _count: { select: { accommodations: { where: { status: 'ACTIVE' } } } } },
        },
      },
    });

    const dataFloors: OccupancyFloor[] = floors.map((floor) => {
      const rooms: OccupancyRoom[] = floor.rooms
        .map((room) => {
          const occupied = room._count.accommodations;
          return {
            id: room.id,
            number: room.number,
            capacity: room.capacity,
            occupied,
            occupancy: computeRoomOccupancy(occupied, room.capacity),
            condition: room.condition,
          };
        })
        .sort((a, b) => naturalCompare(a.number, b.number));
      return { id: floor.id, floorNumber: floor.floorNumber, name: floor.name, rooms };
    });

    return { data: { building, floors: dataFloors } };
  }

  /** POST /buildings — только ADMIN (201); 409 — дубль имени в общежитии. */
  async create(dto: CreateBuildingDto, actor: AuthUser): Promise<{ data: BuildingView }> {
    await this.mustDormitoryExist(dto.dormitoryId);
    const normalized = normalizeOptional(dto);
    await this.mustNameFree(normalized.dormitoryId, normalized.name);

    const row = await withDbErrors(() =>
      this.prisma.building.create({
        data: {
          dormitoryId: normalized.dormitoryId,
          name: normalized.name,
          address: normalized.address ?? null,
          status: normalized.status ?? 'ACTIVE',
          description: normalized.description ?? null,
        },
        include: { _count: { select: { floors: true } } },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'BUILDING_CREATE',
      entityType: 'Building',
      entityId: row.id,
      newValues: { dormitoryId: row.dormitoryId, name: row.name, status: row.status },
      description: 'Создание корпуса',
    });

    return { data: toView(row) };
  }

  /** PATCH /buildings/:id — только ADMIN. */
  async update(
    id: string,
    dto: UpdateBuildingDto,
    actor: AuthUser,
  ): Promise<{ data: BuildingView }> {
    if (!hasProvidedFields(dto)) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const target = await this.prisma.building.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('Корпус не найден.');

    const normalized = normalizeOptional(dto);
    const previousValues: JsonSnapshot = {};
    const newValues: JsonSnapshot = {};
    const data: Prisma.BuildingUpdateInput = {};

    if (normalized.name !== undefined) {
      if (normalized.name !== target.name) {
        await this.mustNameFree(target.dormitoryId, normalized.name, id);
      }
      previousValues.name = target.name;
      newValues.name = normalized.name;
      data.name = normalized.name;
    }
    for (const field of ['address', 'status', 'description'] as const) {
      const value = normalized[field];
      if (value === undefined) continue;
      previousValues[field] = target[field];
      newValues[field] = value;
      data[field] = value;
    }

    const row = await withDbErrors(() =>
      this.prisma.building.update({
        where: { id },
        data,
        include: { _count: { select: { floors: true } } },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'BUILDING_UPDATE',
      entityType: 'Building',
      entityId: id,
      previousValues,
      newValues,
      description: 'Изменение корпуса',
    });

    return { data: toView(row) };
  }

  private async mustDormitoryExist(dormitoryId: string): Promise<void> {
    const dormitory = await this.prisma.dormitory.findUnique({
      where: { id: dormitoryId },
      select: { id: true },
    });
    if (!dormitory) throw new NotFoundException('Общежитие не найдено.');
  }

  private async mustNameFree(
    dormitoryId: string,
    name: string,
    exceptId?: string,
  ): Promise<void> {
    const existing = await this.prisma.building.findFirst({
      where: { dormitoryId, name, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Корпус с таким названием уже существует в этом общежитии.');
    }
  }
}
