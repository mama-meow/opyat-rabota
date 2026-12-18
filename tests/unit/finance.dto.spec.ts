import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { CreateTariffDto } from '../../src/backend/modules/tariffs/dto/create-tariff.dto';
import { UpdateTariffDto } from '../../src/backend/modules/tariffs/dto/update-tariff.dto';
import { CreateChargeDto } from '../../src/backend/modules/charges/dto/create-charge.dto';
import { GenerateChargesDto } from '../../src/backend/modules/charges/dto/generate-charges.dto';
import { CreatePaymentDto } from '../../src/backend/modules/payments/dto/create-payment.dto';
import { CancelPaymentDto } from '../../src/backend/modules/payments/dto/cancel-payment.dto';
import { CreateAdjustmentDto } from '../../src/backend/modules/financial-adjustments/dto/create-adjustment.dto';
import { PeriodParamsDto } from '../../src/backend/modules/finance-periods/dto/period-params.dto';

/**
 * Валидация DTO финансового модуля (Э7, API §16.9–16.13): те же опции
 * ValidationPipe (whitelist + forbidNonWhitelisted). Суммы — строки Decimal
 * c максимум двумя знаками (R-D-57), даты — строго YYYY-MM-DD (без времени).
 */

const UUID_A = '1f2e3d4c-5b6a-4789-8901-23456789abcd';
const UUID_B = '2a3b4c5d-6e7f-4890-9012-3456789abcde';

async function validateDto<T extends object>(
  metatype: new () => T,
  payload: Record<string, unknown>,
): Promise<ValidationError[]> {
  const instance = plainToInstance(metatype, payload);
  return validate(instance, { whitelist: true, forbidNonWhitelisted: true });
}

function hasConstraint(errors: ValidationError[], property: string, name: string): boolean {
  return errors
    .filter((e) => e.property === property)
    .flatMap((e) => Object.keys(e.constraints ?? {}))
    .includes(name);
}

describe('tariffs (Э7): DTO (API §16.9)', () => {
  it('CreateTariffDto: валидный объект проходит', async () => {
    const errors = await validateDto(CreateTariffDto, {
      name: 'Общежитие, 3-местная',
      amount: '3000.00',
      validFrom: '2026-09-01',
      validTo: '2027-06-30',
      description: 'Базовый тариф',
      isDefault: true,
    });
    expect(errors).toEqual([]);
  });

  it('CreateTariffDto: сумма с тремя знаками/нечисло → ошибки', async () => {
    const base = { name: 'Т', validFrom: '2026-09-01' };
    for (const amount of ['3000.005', 'abc', '-5', '']) {
      const errors = await validateDto(CreateTariffDto, { ...base, amount });
      expect(hasConstraint(errors, 'amount', 'matches')).toBe(true);
    }
  });

  it('CreateTariffDto: дата с временем и лишние поля → ошибки', async () => {
    const base = { name: 'Т', amount: '100', validFrom: '2026-09-01' };
    const withTime = await validateDto(CreateTariffDto, {
      ...base,
      validFrom: '2026-09-01T00:00:00.000Z',
    });
    expect(hasConstraint(withTime, 'validFrom', 'isDateOnly')).toBe(true);

    const extra = await validateDto(CreateTariffDto, { ...base, status: 'ACTIVE' });
    expect(extra.length).toBeGreaterThan(0);

    const wrongPeriod = await validateDto(CreateTariffDto, { ...base, periodType: 'WEEKLY' });
    expect(hasConstraint(wrongPeriod, 'periodType', 'isIn')).toBe(true);
  });

  it('UpdateTariffDto: частичное обновление проходит, лишнее поле → 400', async () => {
    expect(await validateDto(UpdateTariffDto, { amount: '3500.00' })).toEqual([]);
    const extra = await validateDto(UpdateTariffDto, { isDefault: true });
    expect(extra.length).toBeGreaterThan(0);
  });
});

describe('charges (Э7): DTO (API §16.10)', () => {
  it('CreateChargeDto: валидный объект проходит', async () => {
    const errors = await validateDto(CreateChargeDto, {
      studentId: UUID_A,
      amount: '1500.50',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
      reason: 'Договор №12',
      tariffId: UUID_B,
    });
    expect(errors).toEqual([]);
  });

  it('CreateChargeDto: без причины/кривая сумма → ошибки; лишнее поле → 400', async () => {
    const base = {
      studentId: UUID_A,
      amount: '100',
      periodStart: '2026-09-01',
      periodEnd: '2026-09-30',
    };
    const noReason = await validateDto(CreateChargeDto, base);
    expect(noReason.length).toBeGreaterThan(0);

    const badAmount = await validateDto(CreateChargeDto, { ...base, reason: 'x', amount: '1.234' });
    expect(hasConstraint(badAmount, 'amount', 'matches')).toBe(true);

    const extra = await validateDto(CreateChargeDto, { ...base, reason: 'x', status: 'ACTIVE' });
    expect(extra.length).toBeGreaterThan(0);
  });

  it('GenerateChargesDto: год/месяц — целые в диапазонах', async () => {
    expect(await validateDto(GenerateChargesDto, { year: 2026, month: 9 })).toEqual([]);

    const badMonth = await validateDto(GenerateChargesDto, { year: 2026, month: 13 });
    expect(badMonth.length).toBeGreaterThan(0);

    const badYear = await validateDto(GenerateChargesDto, { year: 1999, month: 9 });
    expect(badYear.length).toBeGreaterThan(0);

    const zero = await validateDto(GenerateChargesDto, { year: 2026, month: 0 });
    expect(zero.length).toBeGreaterThan(0);
  });
});

describe('payments (Э7): DTO (API §16.11)', () => {
  it('CreatePaymentDto: валидный объект проходит', async () => {
    const errors = await validateDto(CreatePaymentDto, {
      studentId: UUID_A,
      amount: '2000.00',
      paymentDate: '2026-09-10',
      paymentMethod: 'CASH',
      relatedPeriodStart: '2026-09-01',
      description: 'Частичная оплата',
      allocations: [{ chargeId: UUID_B, amount: '2000.00' }],
    });
    expect(errors).toEqual([]);
  });

  it('CreatePaymentDto: неизвестный способ/кривая сумма/кривая аллокация → ошибки', async () => {
    const base = {
      studentId: UUID_A,
      amount: '2000.00',
      paymentDate: '2026-09-10',
    };
    const badMethod = await validateDto(CreatePaymentDto, { ...base, paymentMethod: 'CARD' });
    expect(hasConstraint(badMethod, 'paymentMethod', 'isIn')).toBe(true);

    const badAmount = await validateDto(CreatePaymentDto, { ...base, paymentMethod: 'CASH', amount: 'abc' });
    expect(hasConstraint(badAmount, 'amount', 'matches')).toBe(true);

    const badAlloc = await validateDto(CreatePaymentDto, {
      ...base,
      paymentMethod: 'CASH',
      allocations: [{ chargeId: 'oops', amount: '10.00' }],
    });
    expect(badAlloc.length).toBeGreaterThan(0);

    const extra = await validateDto(CreatePaymentDto, { ...base, paymentMethod: 'CASH', status: 'POSTED' });
    expect(extra.length).toBeGreaterThan(0);
  });

  it('CancelPaymentDto: пустая причина → ошибки', async () => {
    expect(await validateDto(CancelPaymentDto, { reason: 'Ошибка кассира' })).toEqual([]);
    const empty = await validateDto(CancelPaymentDto, { reason: '' });
    expect(empty.length).toBeGreaterThan(0);
  });
});

describe('financial-adjustments (Э7): DTO (API §16.12)', () => {
  it('CreateAdjustmentDto: все пять типов проходят', async () => {
    for (const type of [
      'CHARGE_CORRECTION',
      'PAYMENT_CANCELLATION',
      'REFUND',
      'WRITE_OFF',
      'PAYMENT_REALLOCATION',
    ]) {
      const errors = await validateDto(CreateAdjustmentDto, {
        studentId: UUID_A,
        type,
        amount: '500.00',
        reason: 'Согласовано с заведующим',
        adjustmentDate: '2026-09-15',
        chargeId: UUID_B,
        paymentId: UUID_B,
      });
      expect(errors).toEqual([]);
    }
  });

  it('CreateAdjustmentDto: неизвестный тип → isIn; без причины/даты → ошибки', async () => {
    const base = { studentId: UUID_A, amount: '100', reason: 'x', adjustmentDate: '2026-09-15' };
    const badType = await validateDto(CreateAdjustmentDto, { ...base, type: 'MAGIC' });
    expect(hasConstraint(badType, 'type', 'isIn')).toBe(true);

    const noReason = await validateDto(CreateAdjustmentDto, {
      studentId: UUID_A,
      type: 'REFUND',
      amount: '100',
      adjustmentDate: '2026-09-15',
    });
    expect(noReason.length).toBeGreaterThan(0);

    const noDate = await validateDto(CreateAdjustmentDto, {
      studentId: UUID_A,
      type: 'REFUND',
      amount: '100',
      reason: 'x',
    });
    expect(noDate.length).toBeGreaterThan(0);
  });
});

describe('finance-periods (Э7): параметры :year/:month (API §16.13)', () => {
  it('валидные значения проходят, вне диапазонов → ошибки', async () => {
    expect(await validateDto(PeriodParamsDto, { year: 2026, month: 9 })).toEqual([]);

    for (const payload of [
      { year: 2026, month: 13 },
      { year: 2026, month: 0 },
      { year: 1999, month: 9 },
      { year: '2026', month: 'сентябрь' },
    ]) {
      const errors = await validateDto(PeriodParamsDto, payload);
      expect(errors.length).toBeGreaterThan(0);
    }
  });
});
