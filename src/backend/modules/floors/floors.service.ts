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
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { FloorView, PageMeta } from '../../../shared/types/structures';
import type { CreateFloorDto } from './dto/create-floor.dto';
import type { UpdateFloorDto } from './dto/update-floor.dto';
import type { ListFloorsQueryDto } from './dto/list-floors.query';

/** Белый список сортировки (API §15); по умолчанию — номер этажа. */
const SORTABLE_FIELDS = new Set(['floorNumber', 'name']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toView(row: {
  id: string;
  buildingId: string;
  floorNumber: number;
  name: string | null;
  description: string | null;
}): FloorView {
  return {
    id: row.id,
    buildingId: row.buildingId,
    floorNumber: row.floorNumber,
    name: row.name ?? null,
    description: row.description ?? null,
  };
}

/**
 * Модуль «Этажи» (API §16.6, этап Э5): CRUD без Delete (R-D-46);
 * список только с обязательным filter[buildingId]; 409 — дубль номера
 * в пределах корпуса.
 */
@Injectable()
export class FloorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /floors — filter[buildingId] обязателен (API §16.6). */
  async list(query: ListFloorsQueryDto): Promise<{
    data: FloorView[];
    meta: PageMeta;
  }> {
    const buildingId = filterValue(query, 'buildingId');
    if (!buildingId) {
      throw new BadRequestException('Фильтр filter[buildingId] обязателен для списка этажей.');
    }
    if (!UUID_RE.test(buildingId)) {
      throw new BadRequestException('Некорректный идентификатор корпуса.');
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.FloorWhereInput = { buildingId };

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.FloorOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction }]
      : [{ floorNumber: 'asc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.floor.count({ where }),
      this.prisma.floor.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    return {
      data: rows.map(toView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** POST /floors — только ADMIN (201); 409 — дубль номера в корпусе. */
  async create(dto: CreateFloorDto, actor: AuthUser): Promise<{ data: FloorView }> {
    await this.mustBuildingExist(dto.buildingId);
    const normalized = normalizeOptional(dto);
    await this.mustNumberFree(normalized.buildingId, normalized.floorNumber);

    const row = await withDbErrors(() =>
      this.prisma.floor.create({
        data: {
          buildingId: normalized.buildingId,
          floorNumber: normalized.floorNumber,
          name: normalized.name ?? null,
          description: normalized.description ?? null,
        },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'FLOOR_CREATE',
      entityType: 'Floor',
      entityId: row.id,
      newValues: { buildingId: row.buildingId, floorNumber: row.floorNumber },
      description: 'Создание этажа',
    });

    return { data: toView(row) };
  }

  /** PATCH /floors/:id — только ADMIN; при смене номера — проверка дубля. */
  async update(id: string, dto: UpdateFloorDto, actor: AuthUser): Promise<{ data: FloorView }> {
    if (!hasProvidedFields(dto)) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const target = await this.prisma.floor.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('Этаж не найден.');

    const normalized = normalizeOptional(dto);
    const data: Prisma.FloorUpdateInput = {};
    const previousValues: Record<string, string | number | null> = {};
    const newValues: Record<string, string | number | null> = {};

    if (normalized.floorNumber !== undefined) {
      if (normalized.floorNumber !== target.floorNumber) {
        await this.mustNumberFree(target.buildingId, normalized.floorNumber, id);
      }
      previousValues.floorNumber = target.floorNumber;
      newValues.floorNumber = normalized.floorNumber;
      data.floorNumber = normalized.floorNumber;
    }
    for (const field of ['name', 'description'] as const) {
      const value = normalized[field];
      if (value === undefined) continue;
      previousValues[field] = target[field];
      newValues[field] = value;
      data[field] = value;
    }

    const row = await withDbErrors(() => this.prisma.floor.update({ where: { id }, data }));

    await this.audit.log({
      userId: actor.id,
      action: 'FLOOR_UPDATE',
      entityType: 'Floor',
      entityId: id,
      previousValues,
      newValues,
      description: 'Изменение этажа',
    });

    return { data: toView(row) };
  }

  private async mustBuildingExist(buildingId: string): Promise<void> {
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: { id: true },
    });
    if (!building) throw new NotFoundException('Корпус не найден.');
  }

  private async mustNumberFree(
    buildingId: string,
    floorNumber: number,
    exceptId?: string,
  ): Promise<void> {
    const existing = await this.prisma.floor.findFirst({
      where: { buildingId, floorNumber, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Этаж №${floorNumber} уже существует в этом корпусе.`);
    }
  }
}
