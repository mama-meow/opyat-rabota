import {
  BadRequestException,
  ForbiddenException,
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
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import type { PageMeta } from '../../../shared/types/students';
import type { PaymentView } from '../../../shared/types/finance';
import {
  chargeAmountsFor,
  computeFifoAllocations,
  ensureOpenPeriod,
  fmtMoney,
  money,
  withFinanceErrors,
} from '../finance/finance-common';
import { toAllocationView, toPaymentView, type PaymentRow } from '../finance/finance-view';
import type { CreatePaymentDto } from './dto/create-payment.dto';
import type { CancelPaymentDto } from './dto/cancel-payment.dto';
import type { ListPaymentsQueryDto } from './dto/list-payments.query';

/** Белые списки сортировки (API §15, §16.11). */
const SORTABLE_FIELDS = new Set(['paymentDate', 'amount', 'createdAt']);

const VALID_METHODS = new Set(['CASH', 'BANK_TRANSFER']);
const VALID_STATUSES = new Set(['POSTED', 'REVERSED']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STUDENT_INCLUDE = {
  student: { select: { lastName: true, firstName: true, middleName: true } },
} satisfies Prisma.PaymentInclude;

interface AllocationResult {
  chargeId: string;
  amount: Prisma.Decimal;
}

/**
 * Модуль «Платежи» (API §16.11, ТЗ §9.4, этап Э7):
 * чтение/регистрация — A/C, отмена — только A (R-D-59);
 * авто-аллокация FIFO (R-D-20/R-D-63), ручной выбор — только A;
 * отмена — компенсация (REVERSED + отмена аллокаций), без удаления (№7/КП-5).
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------- чтение ----------

  /** GET /payments — список: фильтры студента/метода/статуса/дат. */
  async list(query: ListPaymentsQueryDto): Promise<{
    data: PaymentView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.PaymentWhereInput = {};

    const studentId = filterValue(query, 'studentId');
    if (studentId !== undefined && studentId !== '') {
      if (!UUID_RE.test(studentId)) {
        throw new BadRequestException('Некорректный идентификатор студента.');
      }
      where.studentId = studentId;
    }

    const method = filterValue(query, 'method');
    if (method !== undefined && method !== '') {
      if (!VALID_METHODS.has(method)) {
        throw new BadRequestException(
          'Некорректный фильтр method: ожидается CASH или BANK_TRANSFER.',
        );
      }
      where.method = method as 'CASH' | 'BANK_TRANSFER';
    }

    const status = filterValue(query, 'status');
    if (status !== undefined && status !== '') {
      if (!VALID_STATUSES.has(status)) {
        throw new BadRequestException(
          'Некорректный фильтр status: ожидается POSTED или REVERSED.',
        );
      }
      where.status = status as 'POSTED' | 'REVERSED';
    }

    if (query.dateFrom || query.dateTo) {
      const range: { gte?: Date; lte?: Date } = {};
      if (query.dateFrom) range.gte = new Date(`${query.dateFrom}T00:00:00.000Z`);
      if (query.dateTo) range.lte = new Date(`${query.dateTo}T00:00:00.000Z`);
      where.paymentDate = range;
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.PaymentOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction } as Prisma.PaymentOrderByWithRelationInput]
      : [{ paymentDate: 'desc' }, { createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.payment.count({ where }),
      this.prisma.payment.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: STUDENT_INCLUDE,
      }),
    ]);

    return {
      data: rows.map(toPaymentView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /payments/:id — карточка + распределения по начислениям. */
  async get(id: string): Promise<{ data: PaymentView }> {
    const row = await this.prisma.payment.findUnique({
      where: { id },
      include: {
        ...STUDENT_INCLUDE,
        allocations: {
          orderBy: { createdAt: 'asc' },
          include: { charge: { select: { periodStart: true } } },
        },
      },
    });
    if (!row) throw new NotFoundException('Платёж не найден.');
    const view = toPaymentView(row);
    view.allocations = row.allocations.map(toAllocationView);
    return { data: view };
  }

  // ---------- мутации ----------

  /**
   * POST /payments — регистрация (API §16.11, §18.5): идемпотентность
   * (Idempotency-Key), период OPEN, аллокация FIFO либо ручной выбор
   * (только A, R-D-63), аудит PAYMENT_REGISTER.
   */
  async create(
    dto: CreatePaymentDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<{ replayed: boolean; status: number; body: { data: PaymentView } }> {
    const amount = money(dto.amount);

    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, status: true, lastName: true, firstName: true, middleName: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
    if (student.status === 'ARCHIVED') {
      throw new UnprocessableEntityException(
        'Студент в архиве: регистрация платежа запрещена.',
      );
    }

    return this.idempotency.execute({
      userId: actor.id,
      scope: 'POST /payments',
      key: idempotencyKey,
      body: dto,
      run: (tx) => this.createInTx(tx, dto, actor, amount, student),
    });
  }

  private async createInTx(
    tx: Tx,
    dto: CreatePaymentDto,
    actor: AuthUser,
    amount: Prisma.Decimal,
    student: {
      id: string;
      status: string;
      lastName: string;
      firstName: string;
      middleName: string | null;
    },
  ): Promise<{ status: number; body: { data: PaymentView } }> {
    const period = await ensureOpenPeriod(tx, dto.paymentDate);

    const payment = await tx.payment.create({
      data: {
        studentId: dto.studentId,
        financePeriodId: period.id,
        amount,
        paymentDate: new Date(`${dto.paymentDate}T00:00:00.000Z`),
        method: dto.paymentMethod,
        relatedPeriodStart: dto.relatedPeriodStart
          ? new Date(`${dto.relatedPeriodStart}T00:00:00.000Z`)
          : null,
        description: dto.description ?? null,
        status: 'POSTED',
        createdBy: actor.id,
      },
    });

    // Аллокация: ручной выбор (только A) либо авто-FIFO (R-D-63)
    let allocations: AllocationResult[];
    if (dto.allocations && dto.allocations.length > 0) {
      if (actor.role !== ROLE_ADMIN) {
        throw new ForbiddenException(
          'Ручное распределение платежа доступно только администратору.',
        );
      }
      allocations = await this.manualAllocations(tx, dto, amount);
    } else {
      allocations = await this.autoFifo(tx, dto.studentId, amount);
    }

    if (allocations.length > 0) {
      await tx.paymentAllocation.createMany({
        data: allocations.map((a) => ({
          paymentId: payment.id,
          chargeId: a.chargeId,
          studentId: dto.studentId,
          amount: a.amount,
          status: 'ACTIVE' as const,
        })),
      });
    }

    await this.audit.logInTx(tx, {
      userId: actor.id,
      action: 'PAYMENT_REGISTER',
      entityType: 'Payment',
      entityId: payment.id,
      newValues: {
        studentId: dto.studentId,
        amount: amount.toFixed(2),
        paymentDate: dto.paymentDate,
        method: dto.paymentMethod,
        allocations: allocations.map((a) => ({
          chargeId: a.chargeId,
          amount: a.amount.toFixed(2),
        })),
      },
      description: 'Регистрация платежа',
    });

    const createdAllocations = await tx.paymentAllocation.findMany({
      where: { paymentId: payment.id },
      orderBy: { createdAt: 'asc' },
    });
    const view = toPaymentView({ ...payment, student });
    view.allocations = createdAllocations.map(toAllocationView);
    return { status: 201, body: { data: view } };
  }

  /**
   * POST /payments/:id/cancel — компенсация (API §16.11, §11.3 БД):
   * FinancialAdjustment(PAYMENT_CANCELLATION) + Payment → REVERSED +
   * активные аллокации → CANCELLED; история не удаляется (КП-5/№7).
   */
  async cancel(
    id: string,
    dto: CancelPaymentDto,
    actor: AuthUser,
  ): Promise<{ data: PaymentView }> {
    return withFinanceErrors(() =>
      withTransaction(this.prisma, async (tx) => {
        const payment = await tx.payment.findUnique({ where: { id } });
        if (!payment) throw new NotFoundException('Платёж не найден.');
        if (payment.status !== 'POSTED') {
          throw new UnprocessableEntityException('Платёж уже отменён.');
        }

        const paymentDateIso = toIsoDate(payment.paymentDate);
        const period = await ensureOpenPeriod(tx, paymentDateIso);

        // Отмена распределений (constraint требует 0 активных у REVERSED)
        await tx.paymentAllocation.updateMany({
          where: { paymentId: id, status: 'ACTIVE' },
          data: { status: 'CANCELLED' },
        });
        const updated = await tx.payment.updateMany({
          where: { id, status: 'POSTED' },
          data: { status: 'REVERSED' },
        });
        if (updated.count === 0) {
          throw new UnprocessableEntityException('Платёж уже отменён.');
        }

        const adjustment = await tx.financialAdjustment.create({
          data: {
            type: 'PAYMENT_CANCELLATION',
            studentId: payment.studentId,
            financePeriodId: period.id,
            paymentId: payment.id,
            amount: payment.amount,
            reason: dto.reason,
            adjustmentDate: payment.paymentDate,
            createdBy: actor.id,
          },
        });

        await this.audit.logInTx(tx, {
          userId: actor.id,
          action: 'PAYMENT_CANCEL',
          entityType: 'Payment',
          entityId: payment.id,
          previousValues: { status: 'POSTED' },
          newValues: {
            status: 'REVERSED',
            adjustmentId: adjustment.id,
            reason: dto.reason,
          },
          description: 'Отмена платежа (компенсация)',
        });

        return {
          data: toPaymentView({ ...payment, status: 'REVERSED' }),
        };
      }),
    );
  }

  // ---------- аллокации ----------

  /** Ручной выбор начислений (только A): проверки остатков (R-D-63). */
  private async manualAllocations(
    tx: Tx,
    dto: CreatePaymentDto,
    paymentAmount: Prisma.Decimal,
  ): Promise<AllocationResult[]> {
    const seen = new Set<string>();
    let total = new Prisma.Decimal(0);
    const parsed: AllocationResult[] = [];

    for (const entry of dto.allocations ?? []) {
      const amount = money(entry.amount, 'Сумма распределения');
      if (seen.has(entry.chargeId)) {
        throw new BadRequestException('Начисление указано в распределении дважды.');
      }
      seen.add(entry.chargeId);
      total = total.add(amount);
      parsed.push({ chargeId: entry.chargeId, amount });
    }
    if (total.gt(paymentAmount)) {
      throw new UnprocessableEntityException(
        'Сумма распределений превышает сумму платежа.',
      );
    }

    const charges = await tx.charge.findMany({
      where: { id: { in: [...seen] } },
      select: { id: true, studentId: true, status: true, amount: true },
    });
    const byId = new Map(charges.map((c) => [c.id, c]));
    const amounts = await chargeAmountsFor(tx, [...seen]);

    for (const entry of parsed) {
      const charge = byId.get(entry.chargeId);
      if (!charge) throw new NotFoundException('Начисление не найдено.');
      if (charge.studentId !== dto.studentId) {
        throw new BadRequestException('Начисление принадлежит другому студенту.');
      }
      if (charge.status !== 'ACTIVE') {
        throw new UnprocessableEntityException('Начисление неактивно: распределение невозможно.');
      }
      const agg = amounts.get(charge.id);
      const remaining = charge.amount
        .sub(agg?.adjusted ?? new Prisma.Decimal(0))
        .sub(agg?.allocated ?? new Prisma.Decimal(0));
      if (entry.amount.gt(remaining)) {
        throw new UnprocessableEntityException(
          `Сумма распределения превышает непогашенный остаток начисления (${fmtMoney(remaining)}).`,
        );
      }
    }
    return parsed;
  }

  /** Авто-аллокация FIFO по старшим неоплаченным начислениям (R-D-20). */
  private async autoFifo(
    tx: Tx,
    studentId: string,
    amount: Prisma.Decimal,
  ): Promise<AllocationResult[]> {
    const charges = await tx.charge.findMany({
      where: { studentId, status: 'ACTIVE' },
      orderBy: [{ periodStart: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, amount: true },
    });
    if (charges.length === 0) return [];

    const amounts = await chargeAmountsFor(
      tx,
      charges.map((c) => c.id),
    );
    const input = charges.map((c) => {
      const agg = amounts.get(c.id);
      const remaining = c.amount
        .sub(agg?.adjusted ?? new Prisma.Decimal(0))
        .sub(agg?.allocated ?? new Prisma.Decimal(0));
      return { id: c.id, remaining: remaining.isNegative() ? new Prisma.Decimal(0) : remaining };
    });
    return computeFifoAllocations(input, amount);
  }
}

/** Тип строки платежа для карточки (экспорт — юнит-тесты). */
export type { PaymentRow };
