import { ForbiddenException } from '@nestjs/common';
import {
  COMMANDANT_STUDENT_EDITABLE_FIELDS,
} from '../../src/shared/types/students';
import {
  adjustmentDebtEffect,
  assertPatchAllowed,
  computeFinancialSummary,
  forbiddenPatchFields,
  formatCents,
  toCents,
  toIsoDate,
} from '../../src/backend/modules/students/student-view';

describe('students (Э4): белый список PATCH для COMMANDANT (R-D-39)', () => {
  it('ADMIN может менять любые поля', () => {
    expect(forbiddenPatchFields('ADMIN', ['lastName', 'status', 'note'])).toEqual([]);
    expect(() => assertPatchAllowed('ADMIN', { lastName: 'Иванов' })).not.toThrow();
  });

  it('COMMANDANT: белый список полей разрешён', () => {
    const allowed = [...COMMANDANT_STUDENT_EDITABLE_FIELDS];
    expect(forbiddenPatchFields('COMMANDANT', allowed)).toEqual([]);
    expect(() => assertPatchAllowed('COMMANDANT', { phone: '+70000000000', note: 'x' })).not.toThrow();
  });

  it('COMMANDANT: поле вне белого списка → 403', () => {
    expect(forbiddenPatchFields('COMMANDANT', ['lastName'])).toEqual(['lastName']);
    expect(forbiddenPatchFields('COMMANDANT', ['status'])).toEqual(['status']);
    expect(forbiddenPatchFields('COMMANDANT', ['phone', 'birthDate'])).toEqual(['birthDate']);
    expect(() => assertPatchAllowed('COMMANDANT', { lastName: 'Иванов' })).toThrow(ForbiddenException);
    expect(() => assertPatchAllowed('COMMANDANT', { status: 'ARCHIVED' })).toThrow(ForbiddenException);
  });

  it('undefined-поля не считаются предоставленными', () => {
    expect(forbiddenPatchFields('COMMANDANT', ['lastName', 'phone'])).toEqual(['lastName']);
    expect(() =>
      assertPatchAllowed('COMMANDANT', { phone: 'x', lastName: undefined }),
    ).not.toThrow();
  });
});

describe('students (Э4): формула задолженности (DATABASE_DESIGN §11.4)', () => {
  it('пустые списки → нули', () => {
    expect(computeFinancialSummary([], [], [])).toEqual({
      totalCharged: '0.00',
      totalPaid: '0.00',
      totalAdjustments: '0.00',
      debt: '0.00',
    });
  });

  it('Долг = Σ Charge − Σ Payment(POSTED) + Σ Adjustment(увелич.) − Σ Adjustment(уменьш.)', () => {
    const charges = [{ amount: '10000.00' }, { amount: '500.50' }];
    const payments = [
      { amount: '7000.00', status: 'POSTED' },
      { amount: '3000.00', status: 'PENDING' }, // не POSTED — не участвует
      { amount: '200.00', status: 'REVERSED' }, // не POSTED — не участвует
    ];
    const adjustments = [
      { amount: '150.00', type: 'REFUND' }, // увеличивает
      { amount: '50.00', type: 'CHARGE_CORRECTION' }, // уменьшает
      { amount: '999.00', type: 'PAYMENT_REALLOCATION' }, // не меняет долг
    ];
    const summary = computeFinancialSummary(charges, payments, adjustments);
    expect(summary.totalCharged).toBe('10500.50');
    expect(summary.totalPaid).toBe('7000.00');
    expect(summary.totalAdjustments).toBe('100.00'); // +150 −50 +0
    expect(summary.debt).toBe('3600.50'); // 10500.50 − 7000.00 + 100.00
  });

  it('знаки корректировок соответствуют R-D-64 (§11.4)', () => {
    // PAYMENT_CANCELLATION не суммируется: эффект через статус платежа REVERSED
    expect(adjustmentDebtEffect('PAYMENT_CANCELLATION')).toBe('0');
    expect(adjustmentDebtEffect('REFUND')).toBe('+');
    expect(adjustmentDebtEffect('CHARGE_CORRECTION')).toBe('-');
    expect(adjustmentDebtEffect('WRITE_OFF')).toBe('-');
    expect(adjustmentDebtEffect('PAYMENT_REALLOCATION')).toBe('0');
    expect(adjustmentDebtEffect('НЕИЗВЕСТНЫЙ_ТИП')).toBe('0');
  });

  it('отменённый платёж и PAYMENT_CANCELLATION не меняют долг дважды (R-D-64)', () => {
    const charges = [{ amount: '3000.00' }];
    const payments = [
      { amount: '3000.00', status: 'POSTED' },
      { amount: '3000.00', status: 'REVERSED' }, // отменён — не участвует
    ];
    const adjustments = [
      { amount: '3000.00', type: 'PAYMENT_CANCELLATION' }, // эффект через статус
    ];
    const summary = computeFinancialSummary(charges, payments, adjustments);
    expect(summary.totalPaid).toBe('3000.00');
    expect(summary.totalAdjustments).toBe('0.00');
    expect(summary.debt).toBe('0.00'); // 3000 − 3000 + 0, без двойного учёта
  });

  it('toCents/formatCents: числа, строки, Decimal-подобные объекты', () => {
    expect(toCents(10.5)).toBe(1050);
    expect(toCents('10.5')).toBe(1050);
    expect(toCents({ toString: () => '0.03' })).toBe(3);
    expect(toCents(undefined)).toBe(0);
    expect(formatCents(1050)).toBe('10.50');
    expect(formatCents(-25)).toBe('-0.25');
  });

  it('toIsoDate: дата без сдвига часовых поясов', () => {
    expect(toIsoDate(new Date(Date.UTC(2026, 0, 5)))).toBe('2026-01-05');
    expect(toIsoDate(new Date(Date.UTC(2026, 11, 31)))).toBe('2026-12-31');
  });
});
