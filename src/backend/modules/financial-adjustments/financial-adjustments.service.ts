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
import type { AdjustmentView } from '../../../shared/types/finance';
import {
  chargeAmountsFor,
  ensureOpenPeriod,
  fmtMoney,
  money,
  withFinanceErrors,
} from '../finance/finance-common';
import { toAdjustmentView } from '../finance/finance-view';
import type { CreateAdjustmentDto } from './dto/create-adjustment.dto';
import type { ListAdjustmentsQueryDto } from './dto/list-adjustments.query';

/** Белые списки сортировки (API §15, §16.12). */
const SORTABLE_FIELDS = new Set(['adjustmentDate', 'createdAt', 'amount']);

const VALID_TYPES = new Set([
  'CHARGE_CORRECTION',
  'PAYMENT_CANCELLATION',
  'REFUND',
  'WRITE_OFF',
  'PAYMENT_REALLOCATION',
]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STUDENT_INCLUDE = {
  student: { select: { lastName: true, firstName: true, middleName: true } },
} satisfies Prisma.FinancialAdjustmentInclude;

/**
 * Модуль «Финансовые корректировки» (API §16.12, §18.6, ТЗ §9.5, Э7):
 * только A (R-D-59); операции неизменяемы; побочные эффекты — R-D-65
 * (эквивалент отмены платежа, лимиты возврата/остатка, перераспределение
 * через отмену старых и создание новой аллокации); последний рубеж —
 * constraint-триггеры БД (→ 422 через withFinanceErrors).
 */
@Injectable()
export class FinancialAdjustmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------- чтение ----------

  /** GET /financial-adjustments — список (только A). */
  async list(query: ListAdjustmentsQueryDto): Promise<{
    data: AdjustmentView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.FinancialAdjustmentWhereInput = {};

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
        throw new BadRequestException('Некорректный фильтр типа корректировки.');
      }
      where.type = type as CreateAdjustmentDto['type'];
    }

    if (query.dateFrom || query.dateTo) {
      const range: { gte?: Date; lte?: Date } = {};
      if (query.dateFrom) range.gte = new Date(`${query.dateFrom}T00:00:00.000Z`);
      if (query.dateTo) range.lte = new Date(`${query.dateTo}T00:00:00.000Z`);
      where.adjustmentDate = range;
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.FinancialAdjustmentOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction } as Prisma.FinancialAdjustmentOrderByWithRelationInput]
      : [{ adjustmentDate: 'desc' }, { createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.financialAdjustment.count({ where }),
      this.prisma.financialAdjustment.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: STUDENT_INCLUDE,
      }),
    ]);

    return {
      data: rows.map(toAdjustmentView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /financial-adjustments/:id — карточка (только A). */
  async get(id: string): Promise<{ data: AdjustmentView }> {
    const row = await this.prisma.financialAdjustment.findUnique({
      where: { id },
      include: STUDENT_INCLUDE,
    });
    if (!row) throw new NotFoundException('Корректировка не найдена.');
    return { data: toAdjustmentView(row) };
  }

  // ---------- мутации ----------

  /**
   * POST /financial-adjustments (API §16.12, §18.6): идемпотентность
   * (Idempotency-Key), проверка связей тип↔ссылка, период OPEN (422),
   * побочные эффекты R-D-65, аудит ADJUSTMENT_CREATE.
   */
  async create(
    dto: CreateAdjustmentDto,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<{
    replayed: boolean;
    status: number;
    body: { data: AdjustmentView };
  }> {
    const amount = money(dto.amount);
    this.assertRefs(dto);

    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, status: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
    if (student.status === 'ARCHIVED') {
      throw new UnprocessableEntityException(
        'Студент в архиве: корректировка запрещена.',
      );
    }

    return this.idempotency.execute({
      userId: actor.id,
      scope: 'POST /financial-adjustments',
      key: idempotencyKey,
      body: dto,
      run: (tx) => this.createInTx(tx, dto, actor, amount),
    });
  }

  /**
   * Согласованность ссылок с типом (API §16.12, chk_fa_refs):
   * CHARGE_CORRECTION/WRITE_OFF → только chargeId;
   * PAYMENT_CANCELLATION/REFUND → только paymentId;
   * PAYMENT_REALLOCATION → paymentId, chargeId (целевое начисление) —
   * в самой записи не сохраняется, уходит только в новую аллокацию.
   */
  private assertRefs(dto: CreateAdjustmentDto): void {
    switch (dto.type) {
      case 'CHARGE_CORRECTION':
      case 'WRITE_OFF':
        if (!dto.chargeId) {
          throw new BadRequestException(
            `Для типа ${dto.type} обязателен chargeId.`,
          );
        }
        if (dto.paymentId) {
          throw new BadRequestException(
            `Для типа ${dto.type} поле paymentId передавать нельзя.`,
          );
        }
        break;
      case 'PAYMENT_CANCELLATION':
      case 'REFUND':
        if (!dto.paymentId) {
          throw new BadRequestException(
            `Для типа ${dto.type} обязателен paymentId.`,
          );
        }
        if (dto.chargeId) {
          throw new BadRequestException(
            `Для типа ${dto.type} поле chargeId передавать нельзя.`,
          );
        }
        break;
      case 'PAYMENT_REALLOCATION':
        if (!dto.paymentId) {
          throw new BadRequestException(
            'Для типа PAYMENT_REALLOCATION обязателен paymentId.',
          );
        }
        if (!dto.chargeId) {
          throw new BadRequestException(
            'Для типа PAYMENT_REALLOCATION обязателен целевой chargeId.',
          );
        }
        break;
      default:
        throw new BadRequestException('Некорректный тип корректировки.');
    }
  }

  private async createInTx(
    tx: Tx,
    dto: CreateAdjustmentDto,
    actor: AuthUser,
    amount: Prisma.Decimal,
  ): Promise<{ status: number; body: { data: AdjustmentView } }> {
    const period = await ensureOpenPeriod(tx, dto.adjustmentDate);

    let chargeId: string | null = null;
    let paymentId: string | null = null;
    let effect: Record<string, unknown> = {};

    switch (dto.type) {
      case 'CHARGE_CORRECTION':
      case 'WRITE_OFF':
        chargeId = dto.chargeId ?? null;
        effect = await this.applyChargeEffect(tx, dto, amount);
        break;
      case 'PAYMENT_CANCELLATION':
        paymentId = dto.paymentId ?? null;
        effect = await this.applyCancellation(tx, dto, amount, actor);
        break;
      case 'REFUND':
        paymentId = dto.paymentId ?? null;
        effect = await this.applyRefund(tx, dto, amount);
        break;
      case 'PAYMENT_REALLOCATION':
        paymentId = dto.paymentId ?? null;
        effect = await this.applyReallocation(tx, dto, amount);
        break;
    }

    const created = await tx.financialAdjustment.create({
      data: {
        type: dto.type,
        studentId: dto.studentId,
        financePeriodId: period.id,
        chargeId,
        paymentId,
        amount,
        reason: dto.reason,
        adjustmentDate: new Date(`${dto.adjustmentDate}T00:00:00.000Z`),
        createdBy: actor.id,
      },
      include: STUDENT_INCLUDE,
    });

    await this.audit.logInTx(tx, {
      userId: actor.id,
      action: 'ADJUSTMENT_CREATE',
      entityType: 'FinancialAdjustment',
      entityId: created.id,
      newValues: {
        type: dto.type,
        studentId: dto.studentId,
        amount: amount.toFixed(2),
        chargeId,
        paymentId,
        reason: dto.reason,
        adjustmentDate: dto.adjustmentDate,
        ...effect,
      },
      description: 'Финансовая корректировка',
    });

    return { status: 201, body: { data: toAdjustmentView(created) } };
  }

  // ---------- побочные эффекты по типам (R-D-65) ----------

  /** CHARGE_CORRECTION/WRITE_OFF: ≤ непогашенного остатка начисления. */
  private async applyChargeEffect(
    tx: Tx,
    dto: CreateAdjustmentDto,
    amount: Prisma.Decimal,
  ): Promise<Record<string, unknown>> {
    const charge = await tx.charge.findUnique({
      where: { id: dto.chargeId! },
      select: { id: true, studentId: true, status: true, amount: true },
    });
    if (!charge) throw new NotFoundException('Начисление не найдено.');
    if (charge.studentId !== dto.studentId) {
      throw new BadRequestException('Начисление принадлежит другому студенту.');
    }
    if (charge.status !== 'ACTIVE') {
      throw new UnprocessableEntityException(
        'Начисление неактивно: корректировка невозможна.',
      );
    }

    const amounts = await chargeAmountsFor(tx, [charge.id]);
    const agg = amounts.get(charge.id);
    const remaining = charge.amount
      .sub(agg?.adjusted ?? new Prisma.Decimal(0))
      .sub(agg?.allocated ?? new Prisma.Decimal(0));
    if (amount.gt(remaining)) {
      throw new UnprocessableEntityException(
        `Сумма корректировки превышает непогашенный остаток начисления (${fmtMoney(remaining)}).`,
      );
    }
    return { remaining: fmtMoney(remaining) };
  }

  /**
   * PAYMENT_CANCELLATION: эквивалент отмены платежа (R-D-65) —
   * amount = сумма платежа, Payment → REVERSED, активные аллокации → CANCELLED;
   * в общий долг не суммируется (эффект через статус, R-D-64).
   */
  private async applyCancellation(
    tx: Tx,
    dto: CreateAdjustmentDto,
    amount: Prisma.Decimal,
    actor: AuthUser,
  ): Promise<Record<string, unknown>> {
    const payment = await tx.payment.findUnique({
      where: { id: dto.paymentId! },
      select: { id: true, studentId: true, status: true, amount: true, paymentDate: true },
    });
    if (!payment) throw new NotFoundException('Платёж не найден.');
    if (payment.studentId !== dto.studentId) {
      throw new BadRequestException('Платёж принадлежит другому студенту.');
    }
    if (payment.status !== 'POSTED') {
      throw new UnprocessableEntityException('Платёж уже отменён.');
    }
    if (!amount.eq(payment.amount)) {
      throw new BadRequestException(
        `Сумма PAYMENT_CANCELLATION должна быть равна сумме платежа (${fmtMoney(payment.amount)}).`,
      );
    }

    // Период платежа тоже должен быть открыт (эквивалент POST /payments/:id/cancel)
    await ensureOpenPeriod(tx, toIsoDate(payment.paymentDate));

    await tx.paymentAllocation.updateMany({
      where: { paymentId: payment.id, status: 'ACTIVE' },
      data: { status: 'CANCELLED' },
    });
    const updated = await tx.payment.updateMany({
      where: { id: payment.id, status: 'POSTED' },
      data: { status: 'REVERSED' },
    });
    if (updated.count === 0) {
      throw new UnprocessableEntityException('Платёж уже отменён.');
    }
    return { paymentStatus: 'REVERSED' };
  }

  /** REFUND: ≤ доступной суммы платежа (сумма − уже оформленные возвраты). */
  private async applyRefund(
    tx: Tx,
    dto: CreateAdjustmentDto,
    amount: Prisma.Decimal,
  ): Promise<Record<string, unknown>> {
    const payment = await tx.payment.findUnique({
      where: { id: dto.paymentId! },
      select: { id: true, studentId: true, status: true, amount: true },
    });
    if (!payment) throw new NotFoundException('Платёж не найден.');
    if (payment.studentId !== dto.studentId) {
      throw new BadRequestException('Платёж принадлежит другому студенту.');
    }
    if (payment.status !== 'POSTED') {
      throw new UnprocessableEntityException(
        'Возврат возможен только для платежа в статусе POSTED.',
      );
    }

    const refunded = await tx.financialAdjustment.aggregate({
      where: { paymentId: payment.id, type: 'REFUND' },
      _sum: { amount: true },
    });
    const available = payment.amount.sub(
      refunded._sum.amount ?? new Prisma.Decimal(0),
    );
    if (amount.gt(available)) {
      throw new UnprocessableEntityException(
        `Сумма возврата превышает доступную сумму платежа (${fmtMoney(available)}).`,
      );
    }

    // Инвариант R-D-20: Σ ACTIVE аллокаций ≤ payment_available
    // (amount − REFUND), поэтому возврат снимает распределения с последних
    // начислений (частичное уменьшение суммы либо CANCELLED — без удаления
    // записей истории; см. constraint-триггер trg_allocation_limits).
    let toRelease = amount;
    const active = await tx.paymentAllocation.findMany({
      where: { paymentId: payment.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, amount: true },
    });
    for (const alloc of active) {
      if (toRelease.lte(0)) break;
      const take = alloc.amount.lt(toRelease) ? alloc.amount : toRelease;
      const next = alloc.amount.sub(take);
      await tx.paymentAllocation.update({
        where: { id: alloc.id },
        data: next.isZero() ? { status: 'CANCELLED' } : { amount: next },
      });
      toRelease = toRelease.sub(take);
    }

    return { available: fmtMoney(available), released: fmtMoney(amount.sub(toRelease)) };
  }

  /**
   * PAYMENT_REALLOCATION: отмена старых активных аллокаций платежа на
   * `amount` + новая активная аллокация на целевой chargeId того же
   * студента (R-D-65); в самой корректировке chargeId = NULL (chk_fa_refs).
   */
  private async applyReallocation(
    tx: Tx,
    dto: CreateAdjustmentDto,
    amount: Prisma.Decimal,
  ): Promise<Record<string, unknown>> {
    const payment = await tx.payment.findUnique({
      where: { id: dto.paymentId! },
      select: { id: true, studentId: true, status: true, amount: true },
    });
    if (!payment) throw new NotFoundException('Платёж не найден.');
    if (payment.studentId !== dto.studentId) {
      throw new BadRequestException('Платёж принадлежит другому студенту.');
    }
    if (payment.status !== 'POSTED') {
      throw new UnprocessableEntityException(
        'Перераспределение возможно только для платежа в статусе POSTED.',
      );
    }

    const charge = await tx.charge.findUnique({
      where: { id: dto.chargeId! },
      select: { id: true, studentId: true, status: true, amount: true },
    });
    if (!charge) throw new NotFoundException('Начисление не найдено.');
    if (charge.studentId !== dto.studentId) {
      throw new BadRequestException('Начисление принадлежит другому студенту.');
    }
    if (charge.status !== 'ACTIVE') {
      throw new UnprocessableEntityException(
        'Начисление неактивно: перераспределение невозможно.',
      );
    }

    // 1) Отмена старых активных аллокаций ровно на `amount` (порядок создания)
    const active = await tx.paymentAllocation.findMany({
      where: { paymentId: payment.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
    });
    let toCancel = amount;
    for (const alloc of active) {
      if (toCancel.lte(0)) break;
      if (alloc.amount.lte(toCancel)) {
        await tx.paymentAllocation.update({
          where: { id: alloc.id },
          data: { status: 'CANCELLED' },
        });
        toCancel = toCancel.sub(alloc.amount);
      } else {
        await tx.paymentAllocation.update({
          where: { id: alloc.id },
          data: { amount: alloc.amount.sub(toCancel) },
        });
        toCancel = new Prisma.Decimal(0);
      }
    }
    if (toCancel.gt(0)) {
      throw new UnprocessableEntityException(
        'Сумма распределений превышает доступную сумму платежа.',
      );
    }

    // 2) Проверка остатка целевого начисления после отмены старых аллокаций
    const amounts = await chargeAmountsFor(tx, [charge.id]);
    const agg = amounts.get(charge.id);
    const remaining = charge.amount
      .sub(agg?.adjusted ?? new Prisma.Decimal(0))
      .sub(agg?.allocated ?? new Prisma.Decimal(0));
    if (amount.gt(remaining)) {
      throw new UnprocessableEntityException(
        `Сумма распределений превышает непогашенный остаток начисления (${fmtMoney(remaining)}).`,
      );
    }

    // 3) Новая активная аллокация (или увеличение существующей пары
    //    payment+charge — частичный UNIQUE ux_allocations_active_payment_charge)
    const existing = await tx.paymentAllocation.findFirst({
      where: { paymentId: payment.id, chargeId: charge.id, status: 'ACTIVE' },
    });
    if (existing) {
      await tx.paymentAllocation.update({
        where: { id: existing.id },
        data: { amount: existing.amount.add(amount) },
      });
    } else {
      await tx.paymentAllocation.create({
        data: {
          paymentId: payment.id,
          chargeId: charge.id,
          studentId: dto.studentId,
          amount,
          status: 'ACTIVE',
        },
      });
    }
    return { targetChargeId: charge.id };
  }
}
