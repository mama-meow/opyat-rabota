import { ForbiddenException } from '@nestjs/common';
import type { Student } from '@prisma/client';
import { toIsoDate } from '../../common/utils/date';
import {
  COMMANDANT_STUDENT_EDITABLE_FIELDS,
  type FinancialHistoryItem,
  type StudentFinancialSummary,
  type StudentRoomRef,
  type StudentView,
} from '../../../shared/types/students';

// Общая утилита дат (общие для студентов/заселений) — реэкспорт для совместимости
export { toIsoDate } from '../../common/utils/date';

/** Код роли (без импорта constants — достаточно локального типа). */
type RoleCode = 'ADMIN' | 'COMMANDANT';

/** Студент → представление API (даты ISO, без служебных полей). */
export function toStudentView(student: Student): StudentView {
  return {
    id: student.id,
    lastName: student.lastName,
    firstName: student.firstName,
    middleName: student.middleName ?? null,
    birthDate: student.birthDate ? toIsoDate(student.birthDate) : null,
    gender: student.gender ?? null,
    phone: student.phone ?? null,
    registrationAddress: student.registrationAddress ?? null,
    educationalInstitution: student.educationalInstitution ?? null,
    faculty: student.faculty ?? null,
    specialty: student.specialty ?? null,
    studentGroup: student.studentGroup ?? null,
    documentType: student.documentType ?? null,
    documentNumber: student.documentNumber ?? null,
    status: student.status,
    note: student.note ?? null,
    createdAt: student.createdAt.toISOString(),
    updatedAt: student.updatedAt.toISOString(),
  };
}

/**
 * Роль-зависимый белый список PATCH (R-D-39 / Q-USER-01):
 * COMMANDANT может менять только контактные/учебные поля, иначе — 403.
 * Чистая функция (юнит-тест): возвращает список запрещённых полей.
 */
export function forbiddenPatchFields(role: RoleCode, providedKeys: string[]): string[] {
  if (role === 'ADMIN') return [];
  const allowed = new Set<string>(COMMANDANT_STUDENT_EDITABLE_FIELDS);
  return providedKeys.filter((key) => !allowed.has(key));
}

/** Бросает 403, если COMMANDANT выходит за белый список полей. */
export function assertPatchAllowed(role: RoleCode, dto: Record<string, unknown>): void {
  const provided = Object.keys(dto).filter((key) => dto[key] !== undefined);
  const forbidden = forbiddenPatchFields(role, provided);
  if (forbidden.length > 0) {
    throw new ForbiddenException(
      `COMMANDANT может редактировать только поля: ${COMMANDANT_STUDENT_EDITABLE_FIELDS.join(', ')}. Запрещено: ${forbidden.join(', ')}.`,
    );
  }
}

/** Сумма в центах: number | строка | Prisma Decimal (Decimal.toString()). */
export function toCents(value: unknown): number {
  if (typeof value === 'number') return Math.round(value * 100);
  if (typeof value === 'string') return Math.round(parseFloat(value) * 100);
  if (value && typeof (value as { toString?: unknown }).toString === 'function') {
    return Math.round(parseFloat(String(value)) * 100);
  }
  return 0;
}

/** Центы → строка с двумя знаками (`"9000.00"`). */
export function formatCents(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Направление влияния корректировки на долг (DATABASE_DESIGN §11.4, R-D-64):
 * PAYMENT_CANCELLATION не суммируется — эффект идёт через статус платежа
 * (REVERSED, платёж уже не входит в Σ POSTED), защита от двойного учёта.
 */
export function adjustmentDebtEffect(
  type: string,
): '+' | '-' | '0' {
  switch (type) {
    case 'REFUND':
      return '+';
    case 'CHARGE_CORRECTION':
    case 'WRITE_OFF':
      return '-';
    case 'PAYMENT_CANCELLATION':
    case 'PAYMENT_REALLOCATION':
      return '0';
    default:
      return '0';
  }
}

interface AmountRow {
  amount: unknown;
}

interface PaymentRow extends AmountRow {
  status: string;
}

interface AdjustmentRow extends AmountRow {
  type: string;
}

/**
 * Сводка финансов строго по формуле DATABASE_DESIGN §11.4 [R-D-64]:
 *   Долг = Σ charge_effective − Σ Payment(POSTED) + Σ REFUND,
 * где charge_effective = Σ Charge − Σ (CHARGE_CORRECTION + WRITE_OFF).
 * PAYMENT_CANCELLATION отдельно не суммируется (эффект через статус
 * платежа REVERSED — он не входит в Σ POSTED), PAYMENT_REALLOCATION = 0,
 * аллокации в общий долг не включаются. Суммы — строки с 2 знаками.
 */
export function computeFinancialSummary(
  charges: AmountRow[],
  payments: PaymentRow[],
  adjustments: AdjustmentRow[],
): StudentFinancialSummary {
  let charged = 0;
  for (const row of charges) charged += toCents(row.amount);

  let paid = 0;
  for (const row of payments) {
    if (row.status === 'POSTED') paid += toCents(row.amount);
  }

  let netAdjustments = 0;
  for (const row of adjustments) {
    const effect = adjustmentDebtEffect(row.type);
    const cents = toCents(row.amount);
    if (effect === '+') netAdjustments += cents;
    else if (effect === '-') netAdjustments -= cents;
    // PAYMENT_CANCELLATION/PAYMENT_REALLOCATION не меняют общий долг (R-D-64)
  }

  const debt = charged - paid + netAdjustments;
  return {
    totalCharged: formatCents(charged),
    totalPaid: formatCents(paid),
    totalAdjustments: formatCents(netAdjustments),
    debt: formatCents(debt),
  };
}

/** Названия корректировок (история студента и отчёты, Э4/Э8). */
export const ADJUSTMENT_LABELS: Record<string, string> = {
  CHARGE_CORRECTION: 'Корректировка начисления',
  PAYMENT_CANCELLATION: 'Отмена платежа',
  REFUND: 'Возврат',
  WRITE_OFF: 'Списание',
  PAYMENT_REALLOCATION: 'Перераспределение',
};

interface HistoryChargeRow {
  id: string;
  periodStart: Date;
  amount: { toFixed(digits: number): string };
  reason: string | null;
  tariffNameSnapshot: string;
}

interface HistoryPaymentRow {
  id: string;
  paymentDate: Date;
  amount: { toFixed(digits: number): string };
  method: string;
  status: string;
}

interface HistoryAdjustmentRow {
  id: string;
  adjustmentDate: Date;
  amount: { toFixed(digits: number): string };
  type: string;
}

/**
 * Строки финансовой истории (ТЗ §10 «Финансовая история студента»):
 * общая сборка для GET /students/:id/financial-history (Э4) и отчёта
 * finance/studentHistory (Э8) — одна реализация без дублирования.
 * Направление влияния на долг — строго R-D-64.
 */
export function financialHistoryItems(
  charges: HistoryChargeRow[],
  payments: HistoryPaymentRow[],
  adjustments: HistoryAdjustmentRow[],
): FinancialHistoryItem[] {
  const items: FinancialHistoryItem[] = [
    ...charges.map((row) => ({
      kind: 'CHARGE' as const,
      id: row.id,
      date: toIsoDate(row.periodStart),
      amount: row.amount.toFixed(2),
      debtEffect: '+' as const,
      label: row.reason
        ? `Начисление: ${row.tariffNameSnapshot} (${row.reason})`
        : `Начисление: ${row.tariffNameSnapshot}`,
    })),
    ...payments.map((row) => ({
      kind: 'PAYMENT' as const,
      id: row.id,
      date: toIsoDate(row.paymentDate),
      amount: row.amount.toFixed(2),
      // REVERSED (отменён) не уменьшает долг — эффект через корректировку (R-D-64)
      debtEffect: (row.status === 'POSTED' ? '-' : '0') as '+' | '-' | '0',
      label:
        row.status === 'POSTED'
          ? `Платёж (${row.method})`
          : `Платёж отменён (${row.method})`,
    })),
    ...adjustments.map((row) => ({
      kind: 'ADJUSTMENT' as const,
      id: row.id,
      date: toIsoDate(row.adjustmentDate),
      amount: row.amount.toFixed(2),
      debtEffect: adjustmentDebtEffect(row.type),
      label: ADJUSTMENT_LABELS[row.type] ?? row.type,
    })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return items;
}

/** Комната активного проживания → ссылка для карточки/списка. */
export function roomRefFromAccommodation(acc: {
  id: string;
  room: {
    id: string;
    number: string;
    floor: { floorNumber: number; building: { id: string; name: string } };
  };
}): StudentRoomRef {
  return {
    accommodationId: acc.id,
    roomId: acc.room.id,
    roomNumber: acc.room.number,
    floorNumber: acc.room.floor.floorNumber,
    buildingId: acc.room.floor.building.id,
    buildingName: acc.room.floor.building.name,
  };
}
