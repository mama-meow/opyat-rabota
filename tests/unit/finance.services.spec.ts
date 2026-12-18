import { jest } from '@jest/globals';
import { ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PaymentsService } from '../../src/backend/modules/payments/payments.service';
import { ChargesService } from '../../src/backend/modules/charges/charges.service';
import type { AuthUser } from '../../src/shared/types/auth';

/**
 * Права и бизнес-правила финансового сервиса (Э7, R-D-59/R-D-60/R-D-63):
 * ручные распределения — только ADMIN (C всегда получает авто-FIFO → 403);
 * генерация — только за завершённые месяцы (422); закрытый период → 422.
 * БД замокана — проверяется логика до/внутри транзакции.
 */

const ADMIN: AuthUser = {
  id: '1f2e3d4c-5b6a-4789-8901-23456789abcd',
  username: 'admin',
  fullName: 'Admin',
  role: 'ADMIN',
} as AuthUser;

const COMMANDANT: AuthUser = { ...ADMIN, role: 'COMMANDANT' } as AuthUser;

function prismaMock(): Record<string, unknown> {
  return {
    student: { findUnique: jest.fn() },
    charge: { findMany: jest.fn(), findUnique: jest.fn() },
    payment: { findUnique: jest.fn() },
    financePeriod: { findUnique: jest.fn() },
    idempotencyKey: {
      findUnique: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };
}

/** tx-мок для createInTx: период OPEN, платёж создаётся, начислений нет. */
function txMock(): Record<string, unknown> {
  return {
    financePeriod: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'p1', year: 2026, month: 9, status: 'OPEN' }),
    },
    payment: {
      create: jest.fn().mockResolvedValue({
        id: 'pay1',
        studentId: ADMIN.id,
        financePeriodId: 'p1',
        amount: new Prisma.Decimal('1000.00'),
        paymentDate: new Date('2026-09-10T00:00:00.000Z'),
        method: 'CASH',
        relatedPeriodStart: null,
        description: null,
        status: 'POSTED',
        createdBy: ADMIN.id,
        createdAt: new Date('2026-09-10T00:00:00.000Z'),
        updatedAt: new Date('2026-09-10T00:00:00.000Z'),
      }),
    },
    charge: { findMany: jest.fn().mockResolvedValue([]) },
    paymentAllocation: {
      createMany: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    financialAdjustment: { groupBy: jest.fn().mockResolvedValue([]) },
  };
}

function makePaymentsService(
  prisma: ReturnType<typeof prismaMock>,
  tx: Record<string, unknown>,
): PaymentsService {
  const audit = { log: jest.fn(), logInTx: jest.fn() };
  const idempotency = {
    execute: jest
      .fn()
      .mockImplementation(async (params: { run: (t: unknown) => Promise<unknown> }) => ({
        replayed: false,
        status: 201,
        // await: отказ run() (403/422) уходит в отклонённый промис execute
        body: await params.run(tx),
      })),
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new PaymentsService(prisma as any, audit as any, idempotency as any);
}

describe('payments (Э7): права на ручные распределения (R-D-59/R-D-63)', () => {
  it('COMMANDANT с allocations → 403 (внутри транзакции, до записи)', async () => {
    const prisma = prismaMock();
    (prisma.student.findUnique as jest.Mock).mockResolvedValue({
      id: ADMIN.id,
      status: 'ACTIVE',
      lastName: 'Иванов',
      firstName: 'Иван',
      middleName: null,
    });
    const tx = txMock();
    const service = makePaymentsService(prisma, tx);

    await expect(
      service.create(
        {
          studentId: ADMIN.id,
          amount: '1000.00',
          paymentDate: '2026-09-10',
          paymentMethod: 'CASH',
          allocations: [{ chargeId: ADMIN.id, amount: '1000.00' }],
        },
        COMMANDANT,
        '00000000-0000-4000-8000-000000000001',
      ),
    ).rejects.toThrow(ForbiddenException);

    // Аллокации не создавались
    expect(tx.paymentAllocation!.createMany).not.toHaveBeenCalled();
  });

  it('ADMIN с allocations проходит (без 403, аллокация пишется)', async () => {
    const prisma = prismaMock();
    (prisma.student.findUnique as jest.Mock).mockResolvedValue({
      id: ADMIN.id,
      status: 'ACTIVE',
      lastName: 'Иванов',
      firstName: 'Иван',
      middleName: null,
    });
    const tx = txMock();
    // Начисление принадлежит студенту, ACTIVE, остаток ≥ суммы распределения
    (tx.charge.findMany as jest.Mock).mockResolvedValue([
      { id: 'c1', studentId: ADMIN.id, status: 'ACTIVE', amount: new Prisma.Decimal('3000.00') },
    ]);
    const service = makePaymentsService(prisma, tx);

    const result = await service.create(
      {
        studentId: ADMIN.id,
        amount: '1000.00',
        paymentDate: '2026-09-10',
        paymentMethod: 'CASH',
        allocations: [{ chargeId: 'c1', amount: '1000.00' }],
      },
      ADMIN,
      '00000000-0000-4000-8000-000000000002',
    );

    expect(result.status).toBe(201);
    expect(tx.paymentAllocation!.createMany).toHaveBeenCalledTimes(1);
  });

  it('архивный студент → 422 до идемпотентности', async () => {
    const prisma = prismaMock();
    (prisma.student.findUnique as jest.Mock).mockResolvedValue({
      id: ADMIN.id,
      status: 'ARCHIVED',
    });
    const service = makePaymentsService(prisma, txMock());
    await expect(
      service.create(
        {
          studentId: ADMIN.id,
          amount: '1000.00',
          paymentDate: '2026-09-10',
          paymentMethod: 'CASH',
        },
        ADMIN,
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(service['idempotency'].execute).not.toHaveBeenCalled();
  });

  it('закрытый период → 422 (КП-5)', async () => {
    const prisma = prismaMock();
    (prisma.student.findUnique as jest.Mock).mockResolvedValue({
      id: ADMIN.id,
      status: 'ACTIVE',
      lastName: 'Иванов',
      firstName: 'Иван',
      middleName: null,
    });
    const tx = txMock();
    (tx.financePeriod!.findUnique as jest.Mock).mockResolvedValue({
      id: 'p2',
      year: 2026,
      month: 9,
      status: 'CLOSED',
    });
    const service = makePaymentsService(prisma, tx);

    await expect(
      service.create(
        {
          studentId: ADMIN.id,
          amount: '1000.00',
          paymentDate: '2026-09-10',
          paymentMethod: 'CASH',
        },
        ADMIN,
        '00000000-0000-4000-8000-000000000003',
      ),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(tx.payment!.create).not.toHaveBeenCalled();
  });
});

describe('charges (Э7): генерация только за завершённые месяцы (R-D-60)', () => {
  function makeChargesService(): ChargesService {
    const prisma = prismaMock();
    const audit = { log: jest.fn(), logInTx: jest.fn() };
    const idempotency = { execute: jest.fn() };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new ChargesService(prisma as any, audit as any, idempotency as any);
  }

  it('текущий месяц → 422 без обращения к БД', async () => {
    const service = makeChargesService();
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;

    await expect(service.generate({ year, month }, ADMIN)).rejects.toThrow(
      UnprocessableEntityException,
    );
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((service as any).prisma.$transaction).not.toHaveBeenCalled();
  });

  it('будущий месяц → 422', async () => {
    const service = makeChargesService();
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    const future = month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };

    await expect(service.generate(future, ADMIN)).rejects.toThrow(UnprocessableEntityException);
  });

  it('прошлый месяц проходит проверку даты (уходит в транзакцию)', async () => {
    const prisma = prismaMock();
    // Транзакция замокана: главное — 422 по R-D-60 НЕ было
    (prisma.$transaction as jest.Mock).mockResolvedValue(undefined);
    const audit = { log: jest.fn(), logInTx: jest.fn() };
    const idempotency = { execute: jest.fn() };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const service = new ChargesService(prisma as any, audit as any, idempotency as any);

    const now = new Date();
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth() + 1;
    const prev = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };

    // Если бы был 422 по R-D-60 — generate бросил бы исключение
    await service.generate(prev, ADMIN);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
  });
});

describe('finance (Э7): Decimal-формат сумм в ответах', () => {
  it('fmtMoney всегда два знака', async () => {
    const { fmtMoney } = await import('../../src/backend/modules/finance/finance-common');
    expect(fmtMoney(new Prisma.Decimal('5'))).toBe('5.00');
    expect(fmtMoney(new Prisma.Decimal('5.1'))).toBe('5.10');
    expect(fmtMoney(new Prisma.Decimal('5.109'))).toBe('5.11');
  });
});
