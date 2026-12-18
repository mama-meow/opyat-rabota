import { jest } from '@jest/globals';
import { Prisma } from '@prisma/client';
import {
  debtorsCountFrom,
  studentDebtMap,
  studentFinanceTotals,
  totalDebtFrom,
} from '../../src/backend/modules/finance/debt-aggregates';

/**
 * Формула долга (DATABASE_DESIGN §11.4, R-D-64, общий агрегат для
 * аналитики Э7 и Dashboard Э8): Долг = Σ charge_effective − Σ POSTED + Σ REFUND;
 * должники и сумма — только по положительным долгам.
 */

const D = (value: string) => new Prisma.Decimal(value);

function makeDb() {
  return {
    charge: {
      groupBy: jest.fn().mockResolvedValue([
        { studentId: 'a', _sum: { amount: D('3000.00') } },
        { studentId: 'b', _sum: { amount: D('3000.00') } },
        { studentId: 'c', _sum: { amount: null } },
      ]),
    },
    financialAdjustment: {
      // вызывается дважды: корректировки начислений, затем возвраты
      groupBy: jest
        .fn()
        .mockResolvedValueOnce([{ studentId: 'a', _sum: { amount: D('500.00') } }])
        .mockResolvedValueOnce([{ studentId: 'b', _sum: { amount: D('100.00') } }]),
    },
    payment: {
      groupBy: jest.fn().mockResolvedValue([
        { studentId: 'a', _sum: { amount: D('1000.00') } },
        { studentId: 'c', _sum: { amount: D('500.00') } },
      ]),
    },
  };
}

describe('studentFinanceTotals (R-D-64)', () => {
  it('долг: charge − корректировки − платежи + возвраты', async () => {
    const db = makeDb();
    const totals = await studentFinanceTotals(db as never);

    const a = totals.get('a');
    expect(a?.charged.toFixed(2)).toBe('2500.00'); // 3000 − 500 (CHARGE_CORRECTION)
    expect(a?.paid.toFixed(2)).toBe('1000.00');
    expect(a?.debt.toFixed(2)).toBe('1500.00');

    const b = totals.get('b');
    expect(b?.charged.toFixed(2)).toBe('3000.00');
    expect(b?.refunds.toFixed(2)).toBe('100.00'); // REFUND увеличивает долг
    expect(b?.debt.toFixed(2)).toBe('3100.00');

    const c = totals.get('c');
    expect(c?.charged.toFixed(2)).toBe('0.00'); // null-сумма → 0
    expect(c?.debt.toFixed(2)).toBe('-500.00'); // переплата
  });

  it('studentDebtMap возвращает долг по каждому студенту', async () => {
    const db = makeDb();
    const map = await studentDebtMap(db as never);
    expect(map.get('a')?.toFixed(2)).toBe('1500.00');
    expect(map.get('b')?.toFixed(2)).toBe('3100.00');
    expect(map.get('c')?.toFixed(2)).toBe('-500.00');
  });
});

describe('должники и сумма задолженности (R-D-58)', () => {
  const map = new Map<string, Prisma.Decimal>([
    ['debtor', D('100.00')],
    ['overpaid', D('-50.00')],
    ['zero', D('0.00')],
    ['debtor2', D('25.50')],
  ]);

  it('debtorsCountFrom — только долг > 0', () => {
    expect(debtorsCountFrom(map)).toBe(2);
    expect(debtorsCountFrom(new Map())).toBe(0);
  });

  it('totalDebtFrom — Σ положительных долгов (переплата не уменьшает)', () => {
    expect(totalDebtFrom(map).toFixed(2)).toBe('125.50');
    expect(totalDebtFrom(new Map()).toFixed(2)).toBe('0.00');
  });
});
