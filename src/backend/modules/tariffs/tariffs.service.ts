import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { filterValue, parseSortParam } from '../../common/utils/query';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { PageMeta } from '../../../shared/types/students';
import type { TariffView } from '../../../shared/types/finance';
import { money, withFinanceErrors } from '../finance/finance-common';
import { toTariffView } from '../finance/finance-view';
import type { CreateTariffDto } from './dto/create-tariff.dto';
import type { UpdateTariffDto } from './dto/update-tariff.dto';
import type { ListTariffsQueryDto } from './dto/list-tariffs.query';

/** Белые списки сортировки (API §15, §16.9). */
const SORTABLE_FIELDS = new Set(['name', 'amount', 'validFrom', 'createdAt']);

const TARIFF_INCLUDE = {
  owner: { select: { lastName: true, firstName: true, middleName: true } },
} satisfies Prisma.TariffInclude;

function toIso(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** Дата − 1 день в формате YYYY-MM-DD. */
function prevDayIso(value: string): string {
  const d = new Date(`${value}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Модуль «Тарифы» (API §16.9, ТЗ §9.1, этап Э7):
 * чтение — A/C, мутации — только A (R-D-59); PATCH создаёт новую версию,
 * закрывая старую; изменение тарифа не переписывает прошлые начисления
 * (снимки в Charge, ТЗ §9.1).
 */
@Injectable()
export class TariffsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /tariffs — список: фильтры status/activeOn, сортировка, пагинация. */
  async list(query: ListTariffsQueryDto): Promise<{
    data: TariffView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.TariffWhereInput = {};

    const status = filterValue(query, 'status');
    if (status !== undefined && status !== '') {
      if (status !== 'ACTIVE' && status !== 'INACTIVE') {
        throw new BadRequestException(
          'Некорректный фильтр статуса: ожидается ACTIVE или INACTIVE.',
        );
      }
      where.status = status;
    }

    const activeOn = filterValue(query, 'activeOn');
    if (activeOn !== undefined && activeOn !== '') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(activeOn)) {
        throw new BadRequestException('filter[activeOn] должна быть в формате YYYY-MM-DD.');
      }
      const day = new Date(`${activeOn}T00:00:00.000Z`);
      where.AND = [
        { validFrom: { lte: day } },
        { OR: [{ validTo: null }, { validTo: { gte: day } }] },
      ];
    }

    const studentId = filterValue(query, 'studentId');
    if (studentId !== undefined && studentId !== '') {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(studentId)
      ) {
        throw new BadRequestException('filter[studentId]: ожидается UUID студента.');
      }
      where.studentId = studentId;
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.TariffOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction } as Prisma.TariffOrderByWithRelationInput]
      : [{ validFrom: 'desc' }, { createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.tariff.count({ where }),
      this.prisma.tariff.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: TARIFF_INCLUDE,
      }),
    ]);

    return {
      data: rows.map(toTariffView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /tariffs/:id — карточка. */
  async get(id: string): Promise<{ data: TariffView }> {
    const row = await this.prisma.tariff.findUnique({
      where: { id },
      include: TARIFF_INCLUDE,
    });
    if (!row) throw new NotFoundException('Тариф не найден.');
    return { data: toTariffView(row) };
  }

  /** POST /tariffs — создание (только A): проверки 400/404/409, аудит. */
  async create(dto: CreateTariffDto, actor: AuthUser): Promise<{ data: TariffView }> {
    const amount = money(dto.amount, 'Сумма тарифа');
    if (dto.validTo && dto.validTo < dto.validFrom) {
      throw new BadRequestException('validTo не может быть раньше validFrom.');
    }
    const isDefault = dto.isDefault ?? false;
    if (isDefault && dto.studentId) {
      throw new BadRequestException(
        'Дефолтный тариф не может быть привязан к студенту (R-D-26).',
      );
    }
    if (dto.studentId) {
      const student = await this.prisma.student.findUnique({
        where: { id: dto.studentId },
        select: { id: true },
      });
      if (!student) throw new NotFoundException('Студент не найден.');
    }
    if (isDefault) {
      const existing = await this.prisma.tariff.findFirst({
        where: { isDefault: true, status: 'ACTIVE' },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException('Активный дефолтный тариф уже существует.');
      }
    }

    const created = await withFinanceErrors(() =>
      this.prisma.tariff.create({
        data: {
          name: dto.name,
          amount,
          periodType: dto.periodType ?? 'MONTHLY',
          validFrom: new Date(`${dto.validFrom}T00:00:00.000Z`),
          validTo: dto.validTo ? new Date(`${dto.validTo}T00:00:00.000Z`) : null,
          description: dto.description ?? null,
          studentId: dto.studentId ?? null,
          isDefault,
          status: 'ACTIVE',
        },
        include: TARIFF_INCLUDE,
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'TARIFF_CREATE',
      entityType: 'Tariff',
      entityId: created.id,
      newValues: {
        name: created.name,
        amount: created.amount.toFixed(2),
        validFrom: dto.validFrom,
        validTo: dto.validTo ?? null,
        isDefault,
      },
      description: 'Создание тарифа',
    });

    return { data: toTariffView(created) };
  }

  /**
   * PATCH /tariffs/:id — обновление версией (API §16.9): старая версия
   * становится INACTIVE (и закрывается по дате, если новая версия начинается
   * позже), создаётся новая запись. Начисления не пересчитываются (ТЗ §9.1).
   */
  async update(
    id: string,
    dto: UpdateTariffDto,
    actor: AuthUser,
  ): Promise<{ data: TariffView }> {
    const old = await this.prisma.tariff.findUnique({
      where: { id },
      include: TARIFF_INCLUDE,
    });
    if (!old) throw new NotFoundException('Тариф не найден.');

    const name = dto.name ?? old.name;
    const amount = dto.amount ? money(dto.amount, 'Сумма тарифа') : old.amount;
    const validFromIso = dto.validFrom ?? toIso(old.validFrom);
    const validToIso = dto.validTo !== undefined ? dto.validTo : old.validTo ? toIso(old.validTo) : null;
    if (validToIso && validToIso < validFromIso) {
      throw new BadRequestException('validTo не может быть раньше validFrom.');
    }

    const created = await withFinanceErrors(() =>
      this.prisma.$transaction(async (tx) => {
        // Закрытие старой версии: INACTIVE + дата окончания (если новая позже)
        const closesAt =
          validFromIso > toIso(old.validFrom) ? prevDayIso(validFromIso) : null;
        await tx.tariff.update({
          where: { id: old.id },
          data: {
            status: 'INACTIVE',
            ...(closesAt && (!old.validTo || closesAt > toIso(old.validTo))
              ? { validTo: new Date(`${closesAt}T00:00:00.000Z`) }
              : {}),
          },
        });
        return tx.tariff.create({
          data: {
            name,
            amount,
            periodType: old.periodType,
            validFrom: new Date(`${validFromIso}T00:00:00.000Z`),
            validTo: validToIso ? new Date(`${validToIso}T00:00:00.000Z`) : null,
            description: dto.description !== undefined ? dto.description : old.description,
            studentId: old.studentId,
            isDefault: old.isDefault,
            status: old.status,
          },
          include: TARIFF_INCLUDE,
        });
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'TARIFF_UPDATE',
      entityType: 'Tariff',
      entityId: created.id,
      previousValues: {
        tariffId: old.id,
        name: old.name,
        amount: old.amount.toFixed(2),
        validFrom: toIso(old.validFrom),
        validTo: old.validTo ? toIso(old.validTo) : null,
        status: old.status,
      },
      newValues: {
        name,
        amount: amount.toFixed(2),
        validFrom: validFromIso,
        validTo: validToIso,
        status: created.status,
      },
      description: 'Новая версия тарифа (старая закрыта)',
    });

    return { data: toTariffView(created) };
  }
}
