import { Prisma } from '@prisma/client';

/**
 * Финансовые агрегаты по студентам (DATABASE_DESIGN §11.4, R-D-64):
 * Долг = Σ charge_effective − Σ Payment(POSTED) + Σ REFUND;
 * PAYMENT_CANCELLATION/REALLOCATION не суммируются (R-D-64).
 * Общий источник для финансовой аналитики (Э7), Dashboard (Э8) и
 * отчёта «Задолженности» (Э8) — без дублирования формулы.
 */

export interface StudentFinanceTotals {
  /** Σ charge_effective = Σ Charge − Σ (CHARGE_CORRECTION + WRITE_OFF). */
  charged: Prisma.Decimal;
  /** Σ Payment(POSTED). */
  paid: Prisma.Decimal;
  /** Σ REFUND. */
  refunds: Prisma.Decimal;
  /** Долг: charged − paid + refunds (может быть отрицательным — переплата). */
  debt: Prisma.Decimal;
}

const zero = (): Prisma.Decimal => new Prisma.Decimal(0);

export async function studentFinanceTotals(
  db: Prisma.TransactionClient,
): Promise<Map<string, StudentFinanceTotals>> {
  const [charges, chargeAdjustments, payments, refunds] = await Promise.all([
    db.charge.groupBy({
      by: ['studentId'],
      where: { status: 'ACTIVE' },
      _sum: { amount: true },
    }),
    db.financialAdjustment.groupBy({
      by: ['studentId'],
      where: { type: { in: ['CHARGE_CORRECTION', 'WRITE_OFF'] } },
      _sum: { amount: true },
    }),
    db.payment.groupBy({
      by: ['studentId'],
      where: { status: 'POSTED' },
      _sum: { amount: true },
    }),
    db.financialAdjustment.groupBy({
      by: ['studentId'],
      where: { type: 'REFUND' },
      _sum: { amount: true },
    }),
  ]);

  const byStudent = new Map<string, StudentFinanceTotals>();
  const entry = (id: string): StudentFinanceTotals => {
    let row = byStudent.get(id);
    if (!row) {
      row = { charged: zero(), paid: zero(), refunds: zero(), debt: zero() };
      byStudent.set(id, row);
    }
    return row;
  };

  for (const row of charges) {
    const e = entry(row.studentId);
    e.charged = e.charged.add(row._sum.amount ?? zero());
  }
  for (const row of chargeAdjustments) {
    const e = entry(row.studentId);
    e.charged = e.charged.sub(row._sum.amount ?? zero());
  }
  for (const row of payments) {
    const e = entry(row.studentId);
    e.paid = e.paid.add(row._sum.amount ?? zero());
  }
  for (const row of refunds) {
    const e = entry(row.studentId);
    e.refunds = e.refunds.add(row._sum.amount ?? zero());
  }
  for (const row of byStudent.values()) {
    row.debt = row.charged.sub(row.paid).add(row.refunds);
  }
  return byStudent;
}

/** Долг по каждому студенту (формула R-D-64). */
export async function studentDebtMap(
  db: Prisma.TransactionClient,
): Promise<Map<string, Prisma.Decimal>> {
  const totals = await studentFinanceTotals(db);
  const map = new Map<string, Prisma.Decimal>();
  for (const [id, row] of totals) map.set(id, row.debt);
  return map;
}

/** Количество должников: долг > 0 (R-D-58/64). */
export function debtorsCountFrom(map: Map<string, Prisma.Decimal>): number {
  let count = 0;
  for (const debt of map.values()) if (debt.gt(0)) count += 1;
  return count;
}

/** Общая сумма задолженности: Σ положительных долгов (переплата не уменьшает долг). */
export function totalDebtFrom(map: Map<string, Prisma.Decimal>): Prisma.Decimal {
  let total = zero();
  for (const debt of map.values()) if (debt.gt(0)) total = total.add(debt);
  return total;
}
