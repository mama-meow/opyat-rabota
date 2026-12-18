import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction, type Tx } from '../../database/transactions';
import { filterValue, parseSortParam } from '../../common/utils/query';
import { toIsoDate } from '../../common/utils/date';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { PageMeta } from '../../../shared/types/students';
import type {
  ChargePaymentStatus,
  ChargeView,
  GenerateChargesResult,
} from '../../../shared/types/finance';
import {
  chargeAmountsFor,
  chargePaymentStatus,
  daysInclusive,
  ensureOpenPeriod,
  isCompletedMonth,
  money,
  monthBounds,
  overlapRange,
  withFinanceErrors,
} from '../finance/finance-common';
import { toChargeView, type ChargeAmounts, type ChargeRow } from '../finance/finance-view';
import type { CreateChargeDto } from './dto/create-charge.dto';
import type { GenerateChargesDto } from './dto/generate-charges.dto';
import type { ListChargesQueryDto } from './dto/list-charges.query';

/** Белые списки сортировки (API §15, §16.10). */
const SORTABLE_FIELDS = new Set(['periodStart', 'amount', 'createdAt', 'type']);

const VALID_TYPES = new Set(['AUTO', 'MANUAL']);
const VALID_PAYMENT_STATUSES = new Set(['open', 'partial', 'paid']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STUDENT_INCLUDE = {
  student: { select: { lastName: true, firstName: true, middleName: true } },
} satisfies Prisma.ChargeInclude;

const ZERO = () => new Prisma.Decimal(0);

/** Ключ настройки политики неполного месяца (R-D-62). */
const POLICY_KEY = 'finance.partialMonthPolicy';

/**
 * Модуль «Начисления» (API §16.10, ТЗ §9.2–9.3, этап Э7):
 * чтение — A/C, ручное начисление и генерация — только A (R-D-59);
 * генерация — только за завершённые календарные месяцы (R-D-60),
 * транзакция all-or-nothing, повтор без дублей (частичный UNIQUE).
 */
@Injectable()
export class ChargesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------- чтение ----------

  /** GET /charges — список: фильтры, вычисляемый paymentStatus, пагинация. */
  async list(query: ListChargesQueryDto): Promise<{
    data: ChargeView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.ChargeWhereInput = {};

    const studentId = filterValue(query, 'studentId');
    if (studentId !== undefined && studentId !== '') {
      if (!UUID_RE.test(studentId)) {
        throw new BadRequestException('Некорректный идентификатор студента.');
      }
      where.studentId = studentId;
    }

    const type = filterValue(query, 'type');
    if (type !== undefined && type !== '') {
      if (!VALID_TYPES.has(type)) {
        throw new BadRequestException('Некорректный фильтр type: ожидается AUTO или MANUAL.');
      }
      where.type = type as 'AUTO' | 'MANUAL';
    }

    if (query.dateFrom || query.dateTo) {
      const range: { gte?: Date; lte?: Date } = {};
      if (query.dateFrom) range.gte = new Date(`${query.dateFrom}T00:00:00.000Z`);
      if (query.dateTo) range.lte = new Date(`${query.dateTo}T00:00:00.000Z`);
      where.periodStart = range;
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.ChargeOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction } as Prisma.ChargeOrderByWithRelationInput]
      : [{ periodStart: 'desc' }, { createdAt: 'desc' }];

    const paymentStatus = filterValue(query, 'paymentStatus');
    if (paymentStatus !== undefined && paymentStatus !== '') {
      if (!VALID_PAYMENT_STATUSES.has(paymentStatus)) {
        throw new BadRequestException(
          'Некорректный фильтр paymentStatus: ожидается open, partial или paid.',
        );
      }
      return this.listByPaymentStatus(
        where,
        orderBy,
        paymentStatus as ChargePaymentStatus,
        page,
        limit,
      );
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.charge.count({ where }),
      this.prisma.charge.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: STUDENT_INCLUDE,
      }),
    ]);
    const amounts = await this.amountsFor(rows.map((row) => row.id));

    return {
      data: rows.map((row) => toChargeView(row, amounts.get(row.id) ?? emptyAmounts())),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /charges/:id — карточка + аллокации платежей. */
  async get(id: string): Promise<{ data: ChargeView }> {
    const row = await this.prisma.charge.findUnique({
      where: { id },
      include: {
        ...STUDENT_INCLUDE,
        allocations: {
          orderBy: { createdAt: 'asc' },
          include: { payment: { select: { paymentDate: true } } },
        },
      },
    });
    if (!row) throw new NotFoundException('Начисление не найдено.');
    const amounts = await this.amountsFor([row.id]);
    const view = toChargeView(row, amounts.get(row.id) ?? emptyAmounts());
    view.allocations = row.allocations.map((a) => ({
      id: a.id,
      chargeId: a.chargeId,
      amount: a.amount.toFixed(2),
      status: a.status,
      paymentId: a.paymentId,
      paymentDate: toIsoDate(a.payment.paymentDate),
    }));
    return { data: view };
  }

  // ---------- мутации ----------

  /**
   * POST /charges — ручное начисление (API §16.10, только A):
   * студент (404/422), проживание периода (422), период OPEN (422),
   * идемпотентность — Idempotency-Key (§19), аудит CHARGE_CREATE.
   */
  async create(
    dto: CreateChargeDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<{ replayed: boolean; status: number; body: { data: ChargeView } }> {
    const amount = money(dto.amount);
    if (dto.periodEnd < dto.periodStart) {
      throw new BadRequestException('periodEnd не может быть раньше periodStart.');
    }

    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, status: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
    if (student.status === 'ARCHIVED') {
      throw new UnprocessableEntityException(
        'Студент в архиве: начисление запрещено.',
      );
    }

    // Проживание, покрывающее период начисления (для Charge.accommodationId)
    const accommodation = await this.prisma.accommodation.findFirst({
      where: {
        studentId: dto.studentId,
        status: { not: 'CANCELLED' },
        checkInDate: { lte: new Date(`${dto.periodEnd}T00:00:00.000Z`) },
        OR: [
          { checkOutDate: null },
          { checkOutDate: { gte: new Date(`${dto.periodStart}T00:00:00.000Z`) } },
        ],
      },
      orderBy: { checkInDate: 'desc' },
      select: { id: true },
    });
    if (!accommodation) {
      throw new UnprocessableEntityException(
        'У студента нет проживания в указанный период: начисление невозможно.',
      );
    }

    let tariff: { id: string; name: string; amount: Prisma.Decimal } | null = null;
    if (dto.tariffId) {
      tariff = await this.prisma.tariff.findUnique({
        where: { id: dto.tariffId },
        select: { id: true, name: true, amount: true },
      });
      if (!tariff) throw new NotFoundException('Тариф не найден.');
    }

    return this.idempotency.execute({
      userId: actor.id,
      scope: 'POST /charges',
      key: idempotencyKey,
      body: dto,
      run: (tx) => this.createInTx(tx, dto, actor, amount, accommodation.id, tariff),
    });
  }

  private async createInTx(
    tx: Tx,
    dto: CreateChargeDto,
    actor: AuthUser,
    amount: Prisma.Decimal,
    accommodationId: string,
    tariff: { id: string; name: string; amount: Prisma.Decimal } | null,
  ): Promise<{ status: number; body: { data: ChargeView } }> {
    const period = await ensureOpenPeriod(tx, dto.periodStart);
    const created = await tx.charge.create({
      data: {
        accommodationId,
        studentId: dto.studentId,
        financePeriodId: period.id,
        type: 'MANUAL',
        status: 'ACTIVE',
        amount,
        tariffId: tariff?.id ?? null,
        tariffNameSnapshot: tariff?.name ?? 'Ручное начисление',
        tariffAmountSnapshot: tariff?.amount ?? amount,
        periodStart: new Date(`${dto.periodStart}T00:00:00.000Z`),
        periodEnd: new Date(`${dto.periodEnd}T00:00:00.000Z`),
        reason: dto.reason,
        createdBy: actor.id,
      },
      include: STUDENT_INCLUDE,
    });

    await this.audit.logInTx(tx, {
      userId: actor.id,
      action: 'CHARGE_CREATE',
      entityType: 'Charge',
      entityId: created.id,
      newValues: {
        studentId: dto.studentId,
        amount: amount.toFixed(2),
        periodStart: dto.periodStart,
        periodEnd: dto.periodEnd,
        reason: dto.reason,
      },
      description: 'Ручное начисление',
    });

    return {
      status: 201,
      body: { data: toChargeView(created, { adjusted: ZERO(), allocated: ZERO() }) },
    };
  }

  /**
   * POST /charges/generate — авто-начисление (API §16.10, §18.4, R-D-60):
   * только завершённые месяцы; одна транзакция: период → проживания →
   * тарифы (R-D-21) → пропорция/полная сумма (R-D-19/R-D-62) → bulk INSERT
   * ON CONFLICT DO NOTHING → created/skipped; без тарифа — полный откат.
   */
  async generate(
    dto: GenerateChargesDto,
    actor: AuthUser,
  ): Promise<{ data: GenerateChargesResult }> {
    if (!isCompletedMonth(dto.year, dto.month)) {
      throw new UnprocessableEntityException(
        'Генерация начислений доступна только за завершённые календарные месяцы.',
      );
    }

    const result = await withFinanceErrors(() =>
      withTransaction(this.prisma, (tx) => this.generateInTx(tx, dto, actor)),
    );
    return { data: result };
  }

  private async generateInTx(
    tx: Tx,
    dto: GenerateChargesDto,
    actor: AuthUser,
  ): Promise<GenerateChargesResult> {
    const { startIso, endIso, days } = monthBounds(dto.year, dto.month);
    const label = `${dto.year}-${String(dto.month).padStart(2, '0')}`;

    // Период: get-or-create; закрытый → 422 (R-D-18)
    const period = await ensureOpenPeriod(tx, startIso);

    // Политика неполного месяца (R-D-62): default proportional, ветка full
    const policy = await this.readPolicy(tx);

    // Проживания, пересекающие месяц (по каждому отдельно — R-D-19/R-D-60)
    const accommodations = await tx.accommodation.findMany({
      where: {
        status: { not: 'CANCELLED' },
        checkInDate: { lte: new Date(`${endIso}T00:00:00.000Z`) },
        OR: [
          { checkOutDate: null },
          { checkOutDate: { gte: new Date(`${startIso}T00:00:00.000Z`) } },
        ],
      },
      orderBy: [{ checkInDate: 'asc' }, { id: 'asc' }],
      select: { id: true, studentId: true, checkInDate: true, checkOutDate: true },
    });

    interface Candidate {
      accommodationId: string;
      studentId: string;
      amount: Prisma.Decimal;
      tariff: { id: string; name: string; amount: Prisma.Decimal };
      periodStart: string;
      periodEnd: string;
    }
    const candidates: Candidate[] = [];
    let missingTariff = 0;

    for (const acc of accommodations) {
      const range = overlapRange(
        toIsoDate(acc.checkInDate),
        acc.checkOutDate ? toIsoDate(acc.checkOutDate) : null,
        startIso,
        endIso,
      );
      if (!range) continue;

      const tariff = await this.selectTariff(tx, acc.studentId, range.startIso, range.endIso);
      if (!tariff) {
        missingTariff += 1;
        continue;
      }

      const occupied = daysInclusive(range.startIso, range.endIso);
      let amount: Prisma.Decimal;
      if (policy === 'full') {
        amount = tariff.amount;
      } else {
        amount = new Prisma.Decimal(
          tariff.amount.mul(occupied).div(days).toFixed(2),
        );
      }
      if (amount.lte(0)) {
        throw new UnprocessableEntityException(
          `Сумма начисления для проживания ${acc.id} округлилась до нуля — проверьте тариф.`,
        );
      }

      candidates.push({
        accommodationId: acc.id,
        studentId: acc.studentId,
        amount,
        tariff,
        periodStart: range.startIso,
        periodEnd: range.endIso,
      });
    }

    // Отсутствие тарифа — полный откат без частичных начислений (R-D-60)
    if (missingTariff > 0) {
      throw new UnprocessableEntityException(
        `Не найден действующий тариф для ${missingTariff} проживаний за ${label}: начисления не созданы.`,
      );
    }

    let created = 0;
    if (candidates.length > 0) {
      const insert = await tx.charge.createMany({
        data: candidates.map((c) => ({
          accommodationId: c.accommodationId,
          studentId: c.studentId,
          financePeriodId: period.id,
          type: 'AUTO' as const,
          status: 'ACTIVE' as const,
          amount: c.amount,
          tariffId: c.tariff.id,
          tariffNameSnapshot: c.tariff.name,
          tariffAmountSnapshot: c.tariff.amount,
          periodStart: new Date(`${c.periodStart}T00:00:00.000Z`),
          periodEnd: new Date(`${c.periodEnd}T00:00:00.000Z`),
          createdBy: actor.id,
        })),
        skipDuplicates: true,
      });
      created = insert.count;
    }

    // Идемпотентный повтор: возвращаем уже созданные записи периода (§18.4)
    const chargeIds = (
      await tx.charge.findMany({
        where: {
          financePeriodId: period.id,
          type: 'AUTO',
          accommodationId: { in: candidates.map((c) => c.accommodationId) },
        },
        select: { id: true },
        orderBy: [{ periodStart: 'asc' }, { createdAt: 'asc' }],
      })
    ).map((row) => row.id);

    const skipped = candidates.length - created;
    await this.audit.logInTx(tx, {
      userId: actor.id,
      action: 'CHARGE_AUTO_GENERATE',
      entityType: 'FinancePeriod',
      entityId: period.id,
      newValues: { period: label, created, skipped, policy },
      description: `Генерация авто-начислений за ${label}`,
    });

    return { period: label, created, skipped, chargeIds };
  }

  /** Политика неполного месяца из Setting (R-D-62); недопустимое → 422. */
  private async readPolicy(tx: Tx): Promise<'proportional' | 'full'> {
    const row = await tx.setting.findUnique({ where: { key: POLICY_KEY } });
    if (!row) return 'proportional';
    const value = typeof row.value === 'string' ? row.value : null;
    if (value !== 'proportional' && value !== 'full') {
      throw new UnprocessableEntityException(
        'Недопустимое значение настройки finance.partialMonthPolicy: ожидается proportional или full.',
      );
    }
    return value;
  }

  /**
   * Выбор тарифа на период (R-D-21): сначала индивидуальный тариф
   * студента, затем глобальный (дефолт, затем самый поздний действующий);
   * тариф должен покрывать весь период начисления.
   */
  private async selectTariff(
    tx: Tx,
    studentId: string,
    startIso: string,
    endIso: string,
  ): Promise<{ id: string; name: string; amount: Prisma.Decimal } | null> {
    const start = new Date(`${startIso}T00:00:00.000Z`);
    const end = new Date(`${endIso}T00:00:00.000Z`);
    const covering = {
      status: 'ACTIVE' as const,
      validFrom: { lte: start },
      OR: [{ validTo: null }, { validTo: { gte: end } }],
    };

    const individual = await tx.tariff.findFirst({
      where: { ...covering, studentId },
      orderBy: { validFrom: 'desc' },
      select: { id: true, name: true, amount: true },
    });
    if (individual) return individual;

    return tx.tariff.findFirst({
      where: { ...covering, studentId: null },
      orderBy: [{ isDefault: 'desc' }, { validFrom: 'desc' }],
      select: { id: true, name: true, amount: true },
    });
  }

  // ---------- агрегаты ----------

  /** Агрегаты — общий хелпер finance-common (список/аллокации/аналитика). */
  private amountsFor(ids: string[]): Promise<Map<string, ChargeAmounts>> {
    return chargeAmountsFor(this.prisma, ids);
  }

  /** Фильтр по вычисляемому paymentStatus: кандидаты → статус → страница. */
  private async listByPaymentStatus(
    where: Prisma.ChargeWhereInput,
    orderBy: Prisma.ChargeOrderByWithRelationInput[],
    paymentStatus: ChargePaymentStatus,
    page: number,
    limit: number,
  ): Promise<{ data: ChargeView[]; meta: PageMeta }> {
    const candidates = await this.prisma.charge.findMany({
      where,
      select: { id: true, amount: true },
      orderBy,
    });
    const amounts = await this.amountsFor(candidates.map((row) => row.id));
    const matched = candidates
      .filter((row) => {
        const a = amounts.get(row.id) ?? emptyAmounts();
        const effective = row.amount.sub(a.adjusted);
        return chargePaymentStatus(effective, a.allocated) === paymentStatus;
      })
      .map((row) => row.id);

    const total = matched.length;
    const pageIds = matched.slice((page - 1) * limit, page * limit);
    const rows = pageIds.length
      ? await this.prisma.charge.findMany({
          where: { id: { in: pageIds } },
          include: STUDENT_INCLUDE,
        })
      : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    const ordered = pageIds
      .map((id) => byId.get(id))
      .filter((row) => row !== undefined) as ChargeRow[];

    return {
      data: ordered.map((row) => toChargeView(row, amounts.get(row.id) ?? emptyAmounts())),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }
}

function emptyAmounts(): ChargeAmounts {
  return { adjusted: new Prisma.Decimal(0), allocated: new Prisma.Decimal(0) };
}
