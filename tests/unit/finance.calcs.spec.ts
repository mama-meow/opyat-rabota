import { jest } from '@jest/globals';
import { Prisma } from '@prisma/client';
import { BadRequestException, UnprocessableEntityException } from '@nestjs/common';
import {
  chargePaymentStatus,
  computeFifoAllocations,
  daysInclusive,
  ensureOpenPeriod,
  fmtMoney,
  isCompletedMonth,
  money,
  monthBounds,
  overlapRange,
} from '../../src/backend/modules/finance/finance-common';
import { hashBody, normalizeBody } from '../../src/backend/common/idempotency/idempotency.service';

/**
 * Финансовые расчёты (Э7, R-D-57…64): деньги только Decimal, пропорция
 * месяца, выбор периода, FIFO-аллокации, статус погашения, идемпотентный
 * хеш тела (R-D-56). Чистые функции без БД.
 */

const dec = (v: string) => new Prisma.Decimal(v);

describe('finance (Э7): деньги Decimal, без floating point (R-D-57)', () => {
  it('money: валидные суммы → Decimal с двумя знаками', () => {
    expect(fmtMoney(money('3000'))).toBe('3000.00');
    expect(fmtMoney(money('3000.5'))).toBe('3000.50');
    expect(fmtMoney(money('0.01'))).toBe('0.01');
    expect(fmtMoney(money('123456789.99'))).toBe('123456789.99');
  });

  it('money: нулевая/отрицательная/дробная ошибка → 400', () => {
    for (const bad of ['0', '0.00', '-100', 'abc', '1.234', '1e5', '', '10,5']) {
      expect(() => money(bad)).toThrow(BadRequestException);
    }
  });

  it('округление пропорции до 2 знаков — без потери копеек', () => {
    // 5000 * 15 / 30 = 2500; 5000 * 7 / 31 = 1129.032… → 1129.03
    expect(fmtMoney(dec(dec('5000').mul(15).div(30).toFixed(2)))).toBe('2500.00');
    expect(fmtMoney(dec(dec('5000').mul(7).div(31).toFixed(2)))).toBe('1129.03');
    // Типичная ловушка floating point: 0.1 + 0.2
    expect(fmtMoney(dec('0.1').add(dec('0.2')))).toBe('0.30');
  });
});

describe('finance (Э7): границы месяца и пропорция (R-D-19/R-D-60)', () => {
  it('monthBounds: високосный и обычный февраль', () => {
    expect(monthBounds(2024, 2)).toEqual({
      startIso: '2024-02-01',
      endIso: '2024-02-29',
      days: 29,
    });
    expect(monthBounds(2026, 2)).toEqual({
      startIso: '2026-02-01',
      endIso: '2026-02-28',
      days: 28,
    });
    expect(monthBounds(2026, 12).endIso).toBe('2026-12-31');
  });

  it('daysInclusive: обе границы включены', () => {
    expect(daysInclusive('2026-09-01', '2026-09-30')).toBe(30);
    expect(daysInclusive('2026-09-10', '2026-09-10')).toBe(1);
    expect(daysInclusive('2026-02-01', '2026-02-28')).toBe(28);
  });

  it('isCompletedMonth: только месяцы строго раньше текущего (R-D-60)', () => {
    const now = new Date();
    const curYear = now.getUTCFullYear();
    const curMonth = now.getUTCMonth() + 1;

    expect(isCompletedMonth(curYear - 1, 12)).toBe(true);
    expect(isCompletedMonth(curYear, curMonth)).toBe(false); // текущий месяц
    expect(isCompletedMonth(curYear, 1)).toBe(curMonth > 1);
    if (curMonth < 12) {
      expect(isCompletedMonth(curYear, curMonth + 1)).toBe(false); // будущий
    }
    // Граница: месяц перед текущим — завершён
    const prev = curMonth === 1 ? { y: curYear - 1, m: 12 } : { y: curYear, m: curMonth - 1 };
    expect(isCompletedMonth(prev.y, prev.m)).toBe(true);
  });

  it('overlapRange: проживание внутри/выходит за месяц/без пересечения', () => {
    expect(overlapRange('2026-09-05', '2026-09-20', '2026-09-01', '2026-09-30')).toEqual({
      startIso: '2026-09-05',
      endIso: '2026-09-20',
    });
    // Заселение 20.08, выселение 05.09 → сентябрь считается с 01.09
    expect(overlapRange('2026-08-20', '2026-09-05', '2026-09-01', '2026-09-30')).toEqual({
      startIso: '2026-09-01',
      endIso: '2026-09-05',
    });
    // Проживание без выселения
    expect(overlapRange('2026-08-20', null, '2026-09-01', '2026-09-30')).toEqual({
      startIso: '2026-09-01',
      endIso: '2026-09-30',
    });
    // Выселение до начала месяца — пересечения нет
    expect(overlapRange('2026-08-01', '2026-08-31', '2026-09-01', '2026-09-30')).toBeNull();
    // Заселение после конца месяца
    expect(overlapRange('2026-10-01', null, '2026-09-01', '2026-09-30')).toBeNull();
  });
});

describe('finance (Э7): FIFO-аллокации (R-D-20/R-D-63)', () => {
  it('платёж покрывает несколько начислений по порядку', () => {
    const charges = [
      { id: 'c1', remaining: dec('3000') },
      { id: 'c2', remaining: dec('3000') },
      { id: 'c3', remaining: dec('3000') },
    ];
    const alloc = computeFifoAllocations(charges, dec('7000'));
    expect(alloc).toHaveLength(3);
    expect(alloc[0]).toEqual({ chargeId: 'c1', amount: dec('3000') });
    expect(alloc[1]).toEqual({ chargeId: 'c2', amount: dec('3000') });
    expect(alloc[2]).toEqual({ chargeId: 'c3', amount: dec('1000') });
  });

  it('частичная оплата: аллокация ≤ остатка начисления (№6)', () => {
    const alloc = computeFifoAllocations([{ id: 'c1', remaining: dec('3000') }], dec('1000'));
    expect(alloc).toHaveLength(1);
    expect(fmtMoney(alloc[0].amount)).toBe('1000.00');
  });

  it('Σ аллокаций ≤ суммы платежа; остаток платежа без начислений теряется', () => {
    const charges = [
      { id: 'c1', remaining: dec('500') },
      { id: 'c2', remaining: dec('500') },
    ];
    const alloc = computeFifoAllocations(charges, dec('3000'));
    const total = alloc.reduce((s, a) => s.add(a.amount), new Prisma.Decimal(0));
    expect(fmtMoney(total)).toBe('1000.00'); // больше начислений нет
    expect(total.lte(dec('3000'))).toBe(true);
  });

  it('погашенные начисления пропускаются (remaining = 0)', () => {
    const alloc = computeFifoAllocations(
      [
        { id: 'paid', remaining: dec('0') },
        { id: 'open', remaining: dec('2000') },
      ],
      dec('500'),
    );
    expect(alloc).toHaveLength(1);
    expect(alloc[0].chargeId).toBe('open');
  });

  it('копеечные остатки — точное деление без floating point', () => {
    const alloc = computeFifoAllocations(
      [
        { id: 'c1', remaining: dec('0.10') },
        { id: 'c2', remaining: dec('0.20') },
      ],
      dec('0.30'),
    );
    expect(alloc.map((a) => fmtMoney(a.amount))).toEqual(['0.10', '0.20']);
  });
});

describe('finance (Э7): статус погашения начисления (API §16.10)', () => {
  it('open / partial / paid по аллокациям к эффективной сумме', () => {
    expect(chargePaymentStatus(dec('3000'), dec('0'))).toBe('open');
    expect(chargePaymentStatus(dec('3000'), dec('1000'))).toBe('partial');
    expect(chargePaymentStatus(dec('3000'), dec('3000'))).toBe('paid');
    expect(chargePaymentStatus(dec('3000'), dec('3500'))).toBe('paid'); // переплата → paid
  });

  it('списание уменьшает эффективную сумму: 3000 − 500 = 2500 → 1000 частично', () => {
    const effective = dec('3000').sub(dec('500'));
    expect(fmtMoney(effective)).toBe('2500.00');
    expect(chargePaymentStatus(effective, dec('1000'))).toBe('partial');
    expect(chargePaymentStatus(effective, dec('2500'))).toBe('paid');
  });
});

describe('finance (Э7): ensureOpenPeriod (R-D-18, КП-5)', () => {
  it('закрытый период → 422, открытый → возврат периода', async () => {
    const openPeriod = {
      id: 'p1',
      year: 2026,
      month: 9,
      status: 'OPEN' as const,
    };
    const closedPeriod = { ...openPeriod, id: 'p2', status: 'CLOSED' as const };

    const txOpen = {
      financePeriod: {
        findUnique: jest.fn().mockResolvedValue(openPeriod),
        create: jest.fn(),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const got = await ensureOpenPeriod(txOpen as any, '2026-09-10');
    expect(got.id).toBe('p1');

    const txClosed = {
      financePeriod: {
        findUnique: jest.fn().mockResolvedValue(closedPeriod),
        create: jest.fn(),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(ensureOpenPeriod(txClosed as any, '2026-09-10')).rejects.toThrow(
      UnprocessableEntityException,
    );
  });

  it('периода нет → создаётся OPEN; гонка создания (P2002) → повторное чтение', async () => {
    const created = { id: 'p3', year: 2026, month: 10, status: 'OPEN' as const };
    const txNew = {
      financePeriod: {
        findUnique: jest.fn().mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue(created),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const got = await ensureOpenPeriod(txNew as any, '2026-10-01');
    expect(got.id).toBe('p3');

    // Конкурентная вставка: create бросает P2002, findUnique возвращает существующий
    const race = Object.assign(new Error('unique'), { code: 'P2002' });
    const txRace = {
      financePeriod: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ id: 'p4', year: 2026, month: 11, status: 'OPEN' as const }),
        create: jest.fn().mockRejectedValue(race),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const gotRace = await ensureOpenPeriod(txRace as any, '2026-11-01');
    expect(gotRace.id).toBe('p4');
  });
});

describe('finance (Э7): идемпотентный хеш тела (R-D-56)', () => {
  it('порядок ключей не меняет хеш', () => {
    const a = { studentId: 's1', amount: '100.00', paymentDate: '2026-09-10' };
    const b = { paymentDate: '2026-09-10', amount: '100.00', studentId: 's1' };
    expect(normalizeBody(a)).toBe(normalizeBody(b));
    expect(hashBody(a)).toBe(hashBody(b));
  });

  it('вложенная структура сортировается рекурсивно', () => {
    const a = { outer: { z: 1, a: [{ y: 2, b: 1 }] }, k: 'v' };
    const b = { k: 'v', outer: { a: [{ b: 1, y: 2 }], z: 1 } };
    expect(hashBody(a)).toBe(hashBody(b));
  });

  it('другое тело → другой хеш (409 IDEMPOTENCY_CONFLICT)', () => {
    expect(hashBody({ amount: '100.00' })).not.toBe(hashBody({ amount: '100.01' }));
    expect(hashBody({ amount: '100.00' })).not.toBe(hashBody({ amount: '100.000' }));
  });

  it('undefined-поля исключаются, как в JSON-теле запроса', () => {
    expect(hashBody({ a: 1, b: undefined })).toBe(hashBody({ a: 1 }));
  });

  it('хеш стабилен между вызовами (SHA-256 hex, 64 символа)', () => {
    const h = hashBody({ x: 1 });
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashBody({ x: 1 })).toBe(h);
  });
});
