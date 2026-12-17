import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors } from '../../database/db-errors';
import { hasProvidedFields, normalizeOptional, parseSortParam } from '../../common/utils/query';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  DormitoryBuildingRef,
  DormitoryCard,
  DormitoryView,
  PageMeta,
} from '../../../shared/types/structures';
import type { CreateDormitoryDto } from './dto/create-dormitory.dto';
import type { UpdateDormitoryDto } from './dto/update-dormitory.dto';
import type { ListDormitoriesQueryDto } from './dto/list-dormitories.query';

/** Белый список сортировки (API §15). */
const SORTABLE_FIELDS = new Set(['name', 'createdAt']);

type JsonSnapshot = { [key: string]: string | number | boolean | null | undefined };

function toView(row: {
  id: string;
  name: string;
  address: string | null;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
}): DormitoryView {
  return {
    id: row.id,
    name: row.name,
    address: row.address ?? null,
    description: row.description ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Модуль «Общежития» (API §16.4, этап Э5).
 * CRUD без Delete (R-D-46): удаление структур не реализуется.
 */
@Injectable()
export class DormitoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /dormitories — пагинация, поиск по названию, сортировка. */
  async list(query: ListDormitoriesQueryDto): Promise<{
    data: DormitoryView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.DormitoryWhereInput = {};

    const search = query.search?.trim();
    if (search) where.name = { contains: search, mode: 'insensitive' };

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.DormitoryOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction }]
      : [{ createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.dormitory.count({ where }),
      this.prisma.dormitory.findMany({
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

  /** GET /dormitories/:id — карточка со списком корпусов (этажи — у корпуса). */
  async get(id: string): Promise<{ data: DormitoryCard }> {
    const dormitory = await this.prisma.dormitory.findUnique({
      where: { id },
      include: {
        buildings: {
          orderBy: { name: 'asc' },
          include: { _count: { select: { floors: true } } },
        },
      },
    });
    if (!dormitory) throw new NotFoundException('Общежитие не найдено.');

    const buildings: DormitoryBuildingRef[] = dormitory.buildings.map((b) => ({
      id: b.id,
      name: b.name,
      status: b.status,
      floorCount: b._count.floors,
    }));

    return { data: { ...toView(dormitory), buildings } };
  }

  /** POST /dormitories — только ADMIN (201). */
  async create(dto: CreateDormitoryDto, actor: AuthUser): Promise<{ data: DormitoryView }> {
    const normalized = normalizeOptional(dto);
    await this.mustNameFree(normalized.name);

    const row = await withDbErrors(() =>
      this.prisma.dormitory.create({
        data: {
          name: normalized.name,
          address: normalized.address ?? null,
          description: normalized.description ?? null,
        },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'DORMITORY_CREATE',
      entityType: 'Dormitory',
      entityId: row.id,
      newValues: { name: row.name },
      description: 'Создание общежития',
    });

    return { data: toView(row) };
  }

  /** PATCH /dormitories/:id — только ADMIN; 409 при занятом имени. */
  async update(
    id: string,
    dto: UpdateDormitoryDto,
    actor: AuthUser,
  ): Promise<{ data: DormitoryView }> {
    if (!hasProvidedFields(dto)) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const target = await this.prisma.dormitory.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('Общежитие не найдено.');

    const normalized = normalizeOptional(dto);
    const previousValues: JsonSnapshot = {};
    const newValues: JsonSnapshot = {};
    const data: Prisma.DormitoryUpdateInput = {};

    if (normalized.name !== undefined) {
      if (normalized.name !== target.name) await this.mustNameFree(normalized.name, id);
      previousValues.name = target.name;
      newValues.name = normalized.name;
      data.name = normalized.name;
    }
    for (const field of ['address', 'description'] as const) {
      const value = normalized[field];
      if (value === undefined) continue;
      previousValues[field] = target[field];
      newValues[field] = value;
      data[field] = value;
    }

    const row = await withDbErrors(() =>
      this.prisma.dormitory.update({ where: { id }, data }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'DORMITORY_UPDATE',
      entityType: 'Dormitory',
      entityId: id,
      previousValues,
      newValues,
      description: 'Изменение общежития',
    });

    return { data: toView(row) };
  }

  private async mustNameFree(name: string, exceptId?: string): Promise<void> {
    const existing = await this.prisma.dormitory.findFirst({
      where: { name, ...(exceptId ? { NOT: { id: exceptId } } : {}) },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('Общежитие с таким названием уже существует.');
    }
  }
}
