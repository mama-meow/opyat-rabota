import { ForbiddenException } from '@nestjs/common';
import type { Student } from '@prisma/client';
import {
  COMMANDANT_STUDENT_EDITABLE_FIELDS,
  type StudentFinancialSummary,
  type StudentRoomRef,
  type StudentView,
} from '../../../shared/types/students';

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

/** DateTime @db.Date → `YYYY-MM-DD` (без сдвига часовых поясов). */
export function toIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

/** Направление влияния корректировки на долг (DATABASE_DESIGN §11.3). */
export function adjustmentDebtEffect(
  type: string,
): '+' | '-' | '0' {
  switch (type) {
    case 'PAYMENT_CANCELLATION':
    case 'REFUND':
      return '+';
    case 'CHARGE_CORRECTION':
    case 'WRITE_OFF':
      return '-';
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
 * Сводка финансов строго по формуле DATABASE_DESIGN §11.4:
 *   Долг = Σ Charge − Σ Payment (status=POSTED) + Σ Adjustment(увелич.) − Σ Adjustment(уменьш.)
 * Формула не изменяется (уточнение к Э4); суммы — строки с 2 знаками.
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
    // PAYMENT_REALLOCATION не меняет общий долг (§11.3)
  }

  const debt = charged - paid + netAdjustments;
  return {
    totalCharged: formatCents(charged),
    totalPaid: formatCents(paid),
    totalAdjustments: formatCents(netAdjustments),
    debt: formatCents(debt),
  };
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
