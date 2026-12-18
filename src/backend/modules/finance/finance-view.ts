import { toIsoDate } from '../../common/utils/date';
import { chargePaymentStatus, fmtMoney, type ChargeAmounts } from './finance-common';
import type {
  AdjustmentView,
  ChargeView,
  FinancePeriodView,
  PaymentAllocationView,
  PaymentView,
  TariffView,
} from '../../../shared/types/finance';
import { Prisma } from '@prisma/client';

/** Суммы по начислению — общий тип (finance-common). */
export type { ChargeAmounts } from './finance-common';

/**
 * Представления финансовых сущностей API (§16.9–16.14, Э7).
 * Суммы — строки с двумя знаками (Decimal, R-D-57); даты — YYYY-MM-DD.
 */

/** ФИО из трёх полей (пустые пропускаются). */
export function fullNameOf(student: {
  lastName: string;
  firstName: string;
  middleName?: string | null;
}): string {
  return [student.lastName, student.firstName, student.middleName].filter(Boolean).join(' ');
}

const dec = (value: unknown): string => fmtMoney(new Prisma.Decimal(String(value ?? 0)));

// ---------- Tariff ----------

export interface TariffRow {
  id: string;
  name: string;
  amount: Prisma.Decimal;
  periodType: 'MONTHLY';
  validFrom: Date;
  validTo: Date | null;
  status: 'ACTIVE' | 'INACTIVE';
  description: string | null;
  studentId: string | null;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Владелец индивидуального тарифа (relation `owner`). */
  owner?: { lastName: string; firstName: string; middleName: string | null } | null;
}

export function toTariffView(row: TariffRow): TariffView {
  return {
    id: row.id,
    name: row.name,
    amount: row.amount.toFixed(2),
    periodType: row.periodType,
    validFrom: toIsoDate(row.validFrom),
    validTo: row.validTo ? toIsoDate(row.validTo) : null,
    status: row.status,
    description: row.description,
    studentId: row.studentId,
    studentName: row.owner ? fullNameOf(row.owner) : null,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------- Charge ----------

export interface ChargeRow {
  id: string;
  studentId: string;
  accommodationId: string;
  financePeriodId: string;
  type: 'AUTO' | 'MANUAL';
  status: 'ACTIVE';
  amount: Prisma.Decimal;
  tariffId: string | null;
  tariffNameSnapshot: string;
  tariffAmountSnapshot: Prisma.Decimal;
  periodStart: Date;
  periodEnd: Date;
  reason: string | null;
  createdAt: Date;
  student?: { lastName: string; firstName: string; middleName: string | null } | null;
}

export function toChargeView(row: ChargeRow, amounts: ChargeAmounts): ChargeView {
  const effective = row.amount.sub(amounts.adjusted);
  return {
    id: row.id,
    studentId: row.studentId,
    fullName: row.student ? fullNameOf(row.student) : null,
    accommodationId: row.accommodationId,
    financePeriodId: row.financePeriodId,
    type: row.type,
    status: row.status,
    amount: row.amount.toFixed(2),
    effectiveAmount: fmtMoney(effective),
    allocatedAmount: fmtMoney(amounts.allocated),
    paymentStatus: chargePaymentStatus(effective, amounts.allocated),
    tariffId: row.tariffId,
    tariffNameSnapshot: row.tariffNameSnapshot,
    tariffAmountSnapshot: row.tariffAmountSnapshot.toFixed(2),
    periodStart: toIsoDate(row.periodStart),
    periodEnd: toIsoDate(row.periodEnd),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------- Payment ----------

export interface PaymentRow {
  id: string;
  studentId: string;
  financePeriodId: string;
  amount: Prisma.Decimal;
  paymentDate: Date;
  method: 'CASH' | 'BANK_TRANSFER';
  relatedPeriodStart: Date | null;
  description: string | null;
  status: 'POSTED' | 'REVERSED';
  createdAt: Date;
  student?: { lastName: string; firstName: string; middleName: string | null } | null;
}

export function toPaymentView(row: PaymentRow): PaymentView {
  return {
    id: row.id,
    studentId: row.studentId,
    fullName: row.student ? fullNameOf(row.student) : null,
    financePeriodId: row.financePeriodId,
    amount: row.amount.toFixed(2),
    paymentDate: toIsoDate(row.paymentDate),
    method: row.method,
    relatedPeriodStart: row.relatedPeriodStart ? toIsoDate(row.relatedPeriodStart) : null,
    description: row.description,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

export function toAllocationView(row: {
  id: string;
  chargeId: string;
  amount: Prisma.Decimal;
  status: 'ACTIVE' | 'CANCELLED';
  charge?: { periodStart: Date } | null;
}): PaymentAllocationView {
  return {
    id: row.id,
    chargeId: row.chargeId,
    amount: row.amount.toFixed(2),
    status: row.status,
    ...(row.charge ? { chargePeriodStart: toIsoDate(row.charge.periodStart) } : {}),
  };
}

// ---------- FinancialAdjustment ----------

export interface AdjustmentRow {
  id: string;
  type:
    | 'CHARGE_CORRECTION'
    | 'PAYMENT_CANCELLATION'
    | 'REFUND'
    | 'WRITE_OFF'
    | 'PAYMENT_REALLOCATION';
  studentId: string;
  financePeriodId: string;
  chargeId: string | null;
  paymentId: string | null;
  amount: Prisma.Decimal;
  reason: string;
  adjustmentDate: Date;
  createdAt: Date;
  student?: { lastName: string; firstName: string; middleName: string | null } | null;
}

export function toAdjustmentView(row: AdjustmentRow): AdjustmentView {
  return {
    id: row.id,
    type: row.type,
    studentId: row.studentId,
    fullName: row.student ? fullNameOf(row.student) : null,
    financePeriodId: row.financePeriodId,
    chargeId: row.chargeId,
    paymentId: row.paymentId,
    amount: row.amount.toFixed(2),
    reason: row.reason,
    adjustmentDate: toIsoDate(row.adjustmentDate),
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------- FinancePeriod ----------

export function toPeriodView(row: {
  id: string;
  year: number;
  month: number;
  status: 'OPEN' | 'CLOSED';
  closedAt: Date | null;
}): FinancePeriodView {
  return {
    id: row.id,
    year: row.year,
    month: row.month,
    status: row.status,
    closedAt: row.closedAt ? row.closedAt.toISOString() : null,
  };
}
