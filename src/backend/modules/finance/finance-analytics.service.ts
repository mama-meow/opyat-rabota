import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { FinanceAnalytics } from '../../../shared/types/finance';
import { debtorsCountFrom, studentDebtMap } from './debt-aggregates';
import { fmtMoney } from './finance-common';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const ZERO = () => new Prisma.Decimal(0);

/**
 * Финансовая аналитика страницы «Финансы» (API §16.14, R-D-61, только A):
 * - `chargedInPeriod`/`paidInPeriod` — только за диапазон дат;
 * - `debtorsCount`/`partiallyPaidCount` — за всё время (R-D-58, без
 *   двойного учёта: PAYMENT_CANCELLATION и PAYMENT_REALLOCATION в долг
 *   не входят — R-D-64);
 * - показатели периода не смешиваются с долгом.
 */
@Injectable()
export class FinanceAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  async get(
    dateFrom?: string | null,
    dateTo?: string | null,
  ): Promise<{ data: FinanceAnalytics }> {
    const from = this.validDate(dateFrom, 'dateFrom');
    const to = this.validDate(dateTo, 'dateTo');
    if (from && to && from > to) {
      throw new BadRequestException('dateFrom не может быть позже dateTo.');
    }

    const range =
      from || to
        ? {
            ...(from ? { gte: new Date(`${from}T00:00:00.000Z`) } : {}),
            ...(to ? { lte: new Date(`${to}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const [chargedInPeriod, paidInPeriod, debtorsCount, partiallyPaidCount] =
      await Promise.all([
        this.chargedInPeriod(range),
        this.paidInPeriod(range),
        this.debtorsCount(),
        this.partiallyPaidCount(),
      ]);

    return {
      data: {
        dateFrom: from ?? null,
        dateTo: to ?? null,
        chargedInPeriod: fmtMoney(chargedInPeriod),
        paidInPeriod: fmtMoney(paidInPeriod),
        debtorsCount,
        partiallyPaidCount,
      },
    };
  }

  private validDate(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (!DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
      throw new BadRequestException(`${field} должна быть в формате YYYY-MM-DD.`);
    }
    return value;
  }

  /** Начислено за период: эффективные суммы начислений с periodStart в диапазоне. */
  private async chargedInPeriod(
    range: { gte?: Date; lte?: Date } | undefined,
  ): Promise<Prisma.Decimal> {
    const charges = await this.prisma.charge.findMany({
      where: range ? { periodStart: range } : {},
      select: { id: true, amount: true },
    });
    if (charges.length === 0) return ZERO();

    const adjustments = await this.prisma.financialAdjustment.groupBy({
      by: ['chargeId'],
      where: {
        chargeId: { in: charges.map((c) => c.id) },
        type: { in: ['CHARGE_CORRECTION', 'WRITE_OFF'] },
      },
      _sum: { amount: true },
    });
    const adjustedByCharge = new Map(
      adjustments
        .filter((row) => row.chargeId !== null)
        .map((row) => [row.chargeId as string, row._sum.amount ?? ZERO()]),
    );

    let total = ZERO();
    for (const charge of charges) {
      total = total
        .add(charge.amount)
        .sub(adjustedByCharge.get(charge.id) ?? ZERO());
    }
    return total;
  }

  /** Оплачено за период: POSTED за период минус REFUND за период (R-D-64). */
  private async paidInPeriod(
    range: { gte?: Date; lte?: Date } | undefined,
  ): Promise<Prisma.Decimal> {
    const [payments, refunds] = await Promise.all([
      this.prisma.payment.aggregate({
        where: { status: 'POSTED', ...(range ? { paymentDate: range } : {}) },
        _sum: { amount: true },
      }),
      this.prisma.financialAdjustment.aggregate({
        where: { type: 'REFUND', ...(range ? { adjustmentDate: range } : {}) },
        _sum: { amount: true },
      }),
    ]);
    return (payments._sum.amount ?? ZERO()).sub(refunds._sum.amount ?? ZERO());
  }

  /**
   * Должники за всё время: Долг = Σ charge_effective − Σ Payment(POSTED)
   * + Σ REFUND по каждому студенту > 0 (R-D-58/R-D-64; общий агрегат
   * debt-aggregates — без дублирования с Dashboard).
   */
  private async debtorsCount(): Promise<number> {
    return debtorsCountFrom(await studentDebtMap(this.prisma));
  }

  /** Студенты хотя бы с одним частично погашенным начислением (0 < аллокации < эффективной суммы). */
  private async partiallyPaidCount(): Promise<number> {
    const charges = await this.prisma.charge.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, studentId: true, amount: true },
    });
    if (charges.length === 0) return 0;

    const [adjustments, allocations] = await Promise.all([
      this.prisma.financialAdjustment.groupBy({
        by: ['chargeId'],
        where: {
          chargeId: { in: charges.map((c) => c.id) },
          type: { in: ['CHARGE_CORRECTION', 'WRITE_OFF'] },
        },
        _sum: { amount: true },
      }),
      this.prisma.paymentAllocation.groupBy({
        by: ['chargeId'],
        where: {
          chargeId: { in: charges.map((c) => c.id) },
          status: 'ACTIVE',
        },
        _sum: { amount: true },
      }),
    ]);

    const adjustedByCharge = new Map(
      adjustments
        .filter((row) => row.chargeId !== null)
        .map((row) => [row.chargeId as string, row._sum.amount ?? ZERO()]),
    );
    const allocatedByCharge = new Map(
      allocations
        .filter((row) => row.chargeId !== null)
        .map((row) => [row.chargeId as string, row._sum.amount ?? ZERO()]),
    );

    const students = new Set<string>();
    for (const charge of charges) {
      const effective = charge.amount.sub(
        adjustedByCharge.get(charge.id) ?? ZERO(),
      );
      const allocated = allocatedByCharge.get(charge.id) ?? ZERO();
      if (allocated.gt(0) && allocated.lt(effective)) {
        students.add(charge.studentId);
      }
    }
    return students.size;
  }
}
