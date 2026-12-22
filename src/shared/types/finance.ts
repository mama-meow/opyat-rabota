import type { PageMeta } from './students';

/**
 * Финансовые сущности (API §16.9–16.14, этап Э7).
 * Суммы — строки с двумя знаками (Decimal PostgreSQL, R-D-57);
 * валюты нет — только RUB, поля currency не существует.
 */

export type TariffPeriodType = 'MONTHLY';
export type TariffStatus = 'ACTIVE' | 'INACTIVE';
export type ChargeType = 'AUTO' | 'MANUAL';
export type ChargeStatus = 'ACTIVE';
export type PaymentMethod = 'CASH' | 'BANK_TRANSFER';
export type PaymentStatus = 'POSTED' | 'REVERSED';
export type PaymentAllocationStatus = 'ACTIVE' | 'CANCELLED';
export type AdjustmentType =
  | 'CHARGE_CORRECTION'
  | 'PAYMENT_CANCELLATION'
  | 'REFUND'
  | 'WRITE_OFF'
  | 'PAYMENT_REALLOCATION';
export type FinancePeriodStatus = 'OPEN' | 'CLOSED';
/** Вычисляемый статус погашения начисления (API §16.10). */
export type ChargePaymentStatus = 'open' | 'partial' | 'paid';

export interface TariffView {
  id: string;
  name: string;
  amount: string;
  periodType: TariffPeriodType;
  validFrom: string;
  validTo: string | null;
  status: TariffStatus;
  description: string | null;
  studentId: string | null;
  /** ФИО владельца индивидуального тарифа (Q-FIN-04), если привязан. */
  studentName?: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChargeView {
  id: string;
  studentId: string;
  fullName: string | null;
  accommodationId: string;
  financePeriodId: string;
  type: ChargeType;
  status: ChargeStatus;
  /** Начисленная сумма (снимок). */
  amount: string;
  /** Действующая сумма после корректировок/списаний (charge_effective). */
  effectiveAmount: string;
  /** Сумма активных аллокаций платежей. */
  allocatedAmount: string;
  paymentStatus: ChargePaymentStatus;
  tariffId: string | null;
  tariffNameSnapshot: string;
  tariffAmountSnapshot: string;
  periodStart: string;
  periodEnd: string;
  reason: string | null;
  createdAt: string;
  /** Только в карточке GET /charges/:id. */
  allocations?: PaymentAllocationView[];
}

export interface PaymentAllocationView {
  id: string;
  chargeId: string;
  amount: string;
  status: PaymentAllocationStatus;
  /** Начисление, в которое распределён платёж (для карточки). */
  chargePeriodStart?: string;
  /** Платёж-источник (для карточки начисления). */
  paymentId?: string;
  paymentDate?: string;
}

export interface PaymentView {
  id: string;
  studentId: string;
  fullName: string | null;
  financePeriodId: string;
  amount: string;
  paymentDate: string;
  method: PaymentMethod;
  relatedPeriodStart: string | null;
  description: string | null;
  status: PaymentStatus;
  createdAt: string;
  /** Только в карточке GET /payments/:id. */
  allocations?: PaymentAllocationView[];
}

export interface AdjustmentView {
  id: string;
  type: AdjustmentType;
  studentId: string;
  fullName: string | null;
  financePeriodId: string;
  chargeId: string | null;
  paymentId: string | null;
  amount: string;
  reason: string;
  adjustmentDate: string;
  createdAt: string;
}

export interface FinancePeriodView {
  id: string;
  year: number;
  month: number;
  status: FinancePeriodStatus;
  closedAt: string | null;
}

/**
 * Финансовая аналитика страницы «Финансы» (R-D-61, только ADMIN).
 * Показатели «за период» не смешиваются с долгом за всё время (R-D-58).
 */
export interface FinanceAnalytics {
  dateFrom: string | null;
  dateTo: string | null;
  /** Начислено за период (действующие суммы начислений периода). */
  chargedInPeriod: string;
  /** Оплачено за период (POSTED за период минус REFUND за период). */
  paidInPeriod: string;
  /** Студенты с долгом > 0 за всё время. */
  debtorsCount: number;
  /** Студенты хотя бы с одним частично погашенным начислением. */
  partiallyPaidCount: number;
}

export interface GenerateChargesResult {
  period: string;
  created: number;
  skipped: number;
  chargeIds: string[];
}

// ---------- параметры списков ----------

export interface TariffListParams {
  page?: number;
  limit?: number;
  status?: TariffStatus;
  /** Дата, на которую должен действовать тариф. */
  activeOn?: string;
  /** Индивидуальные тарифы студента (ТЗ §9.2). */
  studentId?: string;
  sort?: string;
}

export interface ChargeListParams {
  page?: number;
  limit?: number;
  studentId?: string;
  type?: ChargeType;
  paymentStatus?: ChargePaymentStatus;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
}

export interface PaymentListParams {
  page?: number;
  limit?: number;
  studentId?: string;
  method?: PaymentMethod;
  status?: PaymentStatus;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
}

export interface AdjustmentListParams {
  page?: number;
  limit?: number;
  studentId?: string;
  type?: AdjustmentType;
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
}

// ---------- payload'ы ----------

export interface CreateTariffPayload {
  name: string;
  amount: string;
  periodType?: TariffPeriodType;
  validFrom: string;
  validTo?: string | null;
  description?: string | null;
  /** Дефолтный общий тариф — только один активный (R-D-26). */
  isDefault?: boolean;
  /** Индивидуальный тариф студента (ТЗ §9.2); не совместим с isDefault. */
  studentId?: string | null;
}

export interface UpdateTariffPayload {
  name?: string;
  amount?: string;
  validFrom?: string;
  validTo?: string | null;
  description?: string | null;
}

export interface CreateChargePayload {
  studentId: string;
  amount: string;
  periodStart: string;
  periodEnd: string;
  reason: string;
  tariffId?: string | null;
}

export interface PaymentAllocationPayload {
  chargeId: string;
  amount: string;
}

export interface CreatePaymentPayload {
  studentId: string;
  amount: string;
  paymentDate: string;
  paymentMethod: PaymentMethod;
  relatedPeriodStart?: string | null;
  description?: string | null;
  /** Только ADMIN (R-D-63); COMMANDANT всегда получает авто-FIFO. */
  allocations?: PaymentAllocationPayload[];
}

export interface CreateAdjustmentPayload {
  studentId: string;
  type: AdjustmentType;
  amount: string;
  chargeId?: string | null;
  paymentId?: string | null;
  reason: string;
  adjustmentDate: string;
}

export interface GenerateChargesPayload {
  year: number;
  month: number;
}

export type { PageMeta };
