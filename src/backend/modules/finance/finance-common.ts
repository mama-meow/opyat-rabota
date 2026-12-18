import {
  BadRequestException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { mapDbError } from '../../database/db-errors';
import type { Tx } from '../../database/transactions';
import type { ChargePaymentStatus } from '../../../shared/types/finance';

/**
 * Общие хелперы финансового модуля (Этап 7):
 * - деньги — только PostgreSQL Decimal, без floating point (R-D-57);
 * - периоды — get-or-create OPEN и запрет операций в закрытом (R-D-18);
 * - расчёт FIFO-аллокаций (R-D-20/R-D-63) — чистая функция для юнит-тестов;
 * - маппинг constraint-триггеров БД (последний рубеж) в 422 (R-D-65).
 */

const MONEY_RE = /^\d{1,9}(\.\d{1,2})?$/;

/** Строка суммы → Decimal; невалидная/не положительная → 400 (R-D-57). */
export function money(value: string, label = 'Сумма'): Prisma.Decimal {
  if (!MONEY_RE.test(value)) {
    throw new BadRequestException(
      `${label}: ожидается положительное число с максимум двумя знаками после точки.`,
    );
  }
  const dec = new Prisma.Decimal(value);
  if (!dec.gt(0)) {
    throw new BadRequestException(`${label} должна быть больше нуля.`);
  }
  return dec;
}

/** Decimal → строка с двумя знаками (`"3000.00"`). */
export function fmtMoney(value: Prisma.Decimal): string {
  return value.toFixed(2);
}

/** Границы календарного месяца и число дней в нём. */
export function monthBounds(
  year: number,
  month: number,
): { startIso: string; endIso: string; days: number } {
  const startIso = `${year}-${String(month).padStart(2, '0')}-01`;
  const endDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const endIso = `${year}-${String(month).padStart(2, '0')}-${String(endDay).padStart(2, '0')}`;
  return { startIso, endIso, days: endDay };
}

/** Завершённый календарный месяц: месяц строго раньше текущего (R-D-60). */
export function isCompletedMonth(year: number, month: number): boolean {
  const now = new Date();
  const current = now.getUTCFullYear() * 12 + (now.getUTCMonth() + 1);
  return year * 12 + month < current;
}

/** Число дней включительно в интервале [startIso, endIso]. */
export function daysInclusive(startIso: string, endIso: string): number {
  const start = Date.parse(`${startIso}T00:00:00.000Z`);
  const end = Date.parse(`${endIso}T00:00:00.000Z`);
  return Math.round((end - start) / 86_400_000) + 1;
}

/**
 * Пересечение проживания [accStart, accEnd?] с месяцем [monthStart, monthEnd].
 * Обе даты включены; без пересечения — null.
 */
export function overlapRange(
  accStartIso: string,
  accEndIso: string | null,
  monthStartIso: string,
  monthEndIso: string,
): { startIso: string; endIso: string } | null {
  const startIso = accStartIso > monthStartIso ? accStartIso : monthStartIso;
  const endIso = accEndIso === null || accEndIso > monthEndIso ? monthEndIso : accEndIso;
  if (startIso > endIso) return null;
  return { startIso, endIso };
}

interface PeriodRow {
  id: string;
  year: number;
  month: number;
  status: 'OPEN' | 'CLOSED';
}

/**
 * Финансовый период операции: get-or-create OPEN по дате операции;
 * закрытый период → 422 (R-D-18, КП-5 «закрытый период блокирует»).
 * Вызывается внутри транзакции операции.
 */
export async function ensureOpenPeriod(tx: Tx, dateIso: string): Promise<PeriodRow> {
  const year = Number(dateIso.slice(0, 4));
  const month = Number(dateIso.slice(5, 7));
  const label = `${year}-${String(month).padStart(2, '0')}`;

  const existing = await tx.financePeriod.findUnique({
    where: { year_month: { year, month } },
    select: { id: true, year: true, month: true, status: true },
  });
  if (existing) {
    if (existing.status !== 'OPEN') {
      throw new UnprocessableEntityException(
        `Финансовый период ${label} закрыт: операция невозможна.`,
      );
    }
    return existing;
  }
  try {
    return await tx.financePeriod.create({
      data: { year, month, status: 'OPEN' },
      select: { id: true, year: true, month: true, status: true },
    });
  } catch (e) {
    if (
      typeof e === 'object' &&
      e !== null &&
      'code' in e &&
      (e as { code?: unknown }).code === 'P2002'
    ) {
      const row = await tx.financePeriod.findUnique({
        where: { year_month: { year, month } },
        select: { id: true, year: true, month: true, status: true },
      });
      if (row) {
        if (row.status !== 'OPEN') {
          throw new UnprocessableEntityException(
            `Финансовый период ${label} закрыт: операция невозможна.`,
          );
        }
        return row;
      }
    }
    throw e;
  }
}

const P0001_MESSAGE = (e: unknown): string => {
  if (typeof e === 'object' && e !== null && 'message' in e) {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string') return m;
  }
  return '';
};

function isP0001(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'code' in e && (e as { code?: unknown }).code === 'P0001';
}

/**
 * Маппинг ошибок финансовых транзакций: constraint-триггеры БД (последний
 * рубеж R-D-65) → 422 с русским сообщением; остальное — общий маппинг SQL.
 */
export async function withFinanceErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpException) throw e;
    if (isP0001(e)) {
      const message = P0001_MESSAGE(e);
      if (message.startsWith('ALLOCATIONS_EXCEED_PAYMENT_AVAILABLE')) {
        throw new UnprocessableEntityException(
          'Сумма распределений превышает доступную сумму платежа.',
        );
      }
      if (message.startsWith('ALLOCATIONS_EXCEED_CHARGE')) {
        throw new UnprocessableEntityException(
          'Сумма распределений превышает непогашенный остаток начисления.',
        );
      }
      if (message.startsWith('ACTIVE_ALLOCATIONS_ON_REVERSED_PAYMENT')) {
        throw new UnprocessableEntityException(
          'У отменённого платежа остались активные распределения.',
        );
      }
    }
    mapDbError(e);
  }
}

export interface ChargeAmounts {
  /** Сумма корректировок/списаний по начислению. */
  adjusted: Prisma.Decimal;
  /** Сумма активных аллокаций платежей. */
  allocated: Prisma.Decimal;
}

/**
 * Суммы корректировок (CHARGE_CORRECTION/WRITE_OFF) и активных аллокаций
 * по списку начислений — общий агрегат для списков/аллокаций/аналитики.
 */
export async function chargeAmountsFor(
  db: Prisma.TransactionClient,
  ids: string[],
): Promise<Map<string, ChargeAmounts>> {
  const zero = () => new Prisma.Decimal(0);
  const map = new Map<string, ChargeAmounts>(
    ids.map((id) => [id, { adjusted: zero(), allocated: zero() }]),
  );
  if (ids.length === 0) return map;

  const adjustments = await db.financialAdjustment.groupBy({
    by: ['chargeId'],
    where: { chargeId: { in: ids }, type: { in: ['CHARGE_CORRECTION', 'WRITE_OFF'] } },
    _sum: { amount: true },
  });
  const allocations = await db.paymentAllocation.groupBy({
    by: ['chargeId'],
    where: { chargeId: { in: ids }, status: 'ACTIVE' },
    _sum: { amount: true },
  });

  for (const row of adjustments) {
    if (row.chargeId) {
      const prev = map.get(row.chargeId);
      if (prev) prev.adjusted = row._sum.amount ?? zero();
    }
  }
  for (const row of allocations) {
    if (row.chargeId) {
      const prev = map.get(row.chargeId);
      if (prev) prev.allocated = row._sum.amount ?? zero();
    }
  }
  return map;
}

export interface FifoChargeInput {
  id: string;
  /** Непогашенный остаток: charge_effective − активные аллокации. */
  remaining: Prisma.Decimal;
}

export interface FifoAllocation {
  chargeId: string;
  amount: Prisma.Decimal;
}

/**
 * Авто-аллокация FIFO (R-D-20/R-D-63): старшие неоплаченные начисления
 * первыми; Σ аллокаций ≤ суммы платежа; аллокация ≤ остатка начисления.
 * Порядок входного массива — порядок начислений (periodStart asc).
 * Чистая функция (юнит-тест).
 */
export function computeFifoAllocations(
  charges: FifoChargeInput[],
  paymentAmount: Prisma.Decimal,
): FifoAllocation[] {
  const allocations: FifoAllocation[] = [];
  let left = paymentAmount;
  for (const charge of charges) {
    if (left.lte(0)) break;
    if (charge.remaining.lte(0)) continue;
    const portion = Prisma.Decimal.min(left, charge.remaining);
    allocations.push({ chargeId: charge.id, amount: portion });
    left = left.sub(portion);
  }
  return allocations;
}

/** Вычисляемый статус погашения начисления (API §16.10). */
export function chargePaymentStatus(
  effective: Prisma.Decimal,
  allocated: Prisma.Decimal,
): ChargePaymentStatus {
  if (allocated.lte(0)) return 'open';
  if (allocated.gte(effective)) return 'paid';
  return 'partial';
}
