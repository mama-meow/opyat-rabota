import type { PaymentMethod, PaymentStatus } from './finance';

/**
 * Dashboard (API §16.15, ТЗ §11, этап Э8).
 * Все значения — агрегаты Backend, без демо-чисел (ТЗ §11).
 * Суммы — строки с двумя знаками (Decimal, R-D-57).
 */

export interface DashboardSummary {
  /** Студенты со статусом ACTIVE (без архива). */
  totalStudents: number;
  /** Студенты с активным проживанием. */
  currentResidents: number;
  /** Свободные места: Σ вместимость комнат − занятые места. */
  freeBeds: number;
  occupiedRooms: number;
  freeRooms: number;
  /** Студенты с положительным долгом (R-D-58/64). */
  debtorsCount: number;
  /** Общая сумма задолженности: Σ положительных долгов. */
  totalDebt: string;
}

export type DashboardChartType =
  | 'checkins'
  | 'occupancy'
  | 'payments'
  | 'chargesVsPayments';

/** Динамика заселений: количество заселений по месяцам. */
export interface CheckinsPoint {
  period: string;
  count: number;
}

/** Загруженность корпусов — снимок на текущий момент. */
export interface OccupancyPoint {
  buildingId: string;
  name: string;
  beds: number;
  occupied: number;
  free: number;
  /** Заполненность в %, округление до 2 знаков. */
  rate: number;
}

/** Динамика платежей: сумма POSTED-платежей по месяцам. */
export interface PaymentsPoint {
  period: string;
  amount: string;
}

/** Начисления и поступления по месяцам. */
export interface ChargesVsPaymentsPoint {
  period: string;
  charged: string;
  paid: string;
}

export type DashboardChartResult =
  | { chart: 'checkins'; points: CheckinsPoint[] }
  | { chart: 'occupancy'; points: OccupancyPoint[] }
  | { chart: 'payments'; points: PaymentsPoint[] }
  | { chart: 'chargesVsPayments'; points: ChargesVsPaymentsPoint[] };

export interface RecentCheckin {
  id: string;
  studentId: string;
  fullName: string;
  building: string;
  room: string;
  checkInDate: string;
}

export interface RecentCheckout {
  id: string;
  studentId: string;
  fullName: string;
  building: string;
  room: string;
  checkOutDate: string;
}

export interface RecentPayment {
  id: string;
  studentId: string;
  fullName: string;
  amount: string;
  paymentDate: string;
  method: PaymentMethod;
  status: PaymentStatus;
}

/** Последняя административная операция (AuditLog, без событий входа). */
export interface RecentAdminOperation {
  id: string;
  action: string;
  entityType: string;
  user: string | null;
  description: string | null;
  timestamp: string;
}

export interface DashboardRecent {
  checkins: RecentCheckin[];
  checkouts: RecentCheckout[];
  payments: RecentPayment[];
  adminOperations: RecentAdminOperation[];
}
