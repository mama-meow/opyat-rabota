import { jest } from '@jest/globals';
import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DashboardService } from '../../src/backend/modules/dashboard/dashboard.service';
import type { DashboardChartType } from '../../src/shared/types/dashboard';

/**
 * Dashboard (Э8, ТЗ §11): карточки считаются из БД (без демо-чисел),
 * графики бакетируются по месяцам, recent ограничивает take (1–50),
 * некорректные даты/типы → 400.
 */

const D = (value: string) => new Prisma.Decimal(value);

function makeService() {
  const prisma = {
    student: { count: jest.fn().mockResolvedValue(4) },
    accommodation: {
      count: jest.fn().mockResolvedValue(2),
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    room: { findMany: jest.fn().mockResolvedValue([]) },
    building: { findMany: jest.fn().mockResolvedValue([]) },
    charge: { groupBy: jest.fn().mockResolvedValue([]), findMany: jest.fn().mockResolvedValue([]) },
    financialAdjustment: {
      groupBy: jest.fn().mockResolvedValue([]),
    },
    payment: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
    },
    auditLog: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new DashboardService(prisma as never);
  return { service, prisma };
}

describe('summary (7 карточек §11)', () => {
  it('считает студентов, места, комнаты и долг из данных БД', async () => {
    const { service, prisma } = makeService();

    // count в сервисе считает только ACTIVE (архив не попадает в карточку)
    prisma.student.count.mockResolvedValue(4);
    prisma.accommodation.count.mockResolvedValue(2); // активных проживания
    prisma.room.findMany.mockResolvedValue([{ capacity: 2 }, { capacity: 1 }]);
    prisma.accommodation.groupBy.mockResolvedValue([
      { roomId: 'r1', _count: { _all: 1 } },
      { roomId: 'r2', _count: { _all: 1 } },
    ]);
    prisma.charge.groupBy.mockResolvedValue([
      { studentId: 'a', _sum: { amount: D('3000.00') } },
    ]);
    prisma.financialAdjustment.groupBy.mockResolvedValue([]);
    prisma.payment.groupBy.mockResolvedValue([
      { studentId: 'a', _sum: { amount: D('1000.00') } },
    ]);

    const { data } = await service.summary();

    expect(data.totalStudents).toBe(4);
    expect(data.currentResidents).toBe(2);
    expect(data.freeBeds).toBe(1); // 3 мест − 2 занятых
    expect(data.occupiedRooms).toBe(2);
    expect(data.freeRooms).toBe(0); // 2 комнаты − 2 занятых
    expect(data.debtorsCount).toBe(1); // долг 3000 − 1000 = 2000 > 0
    expect(data.totalDebt).toBe('2000.00'); // Decimal, два знака (R-D-57)
  });

  it('негативный долг (переплата) не входит в должников и сумму', async () => {
    const { service, prisma } = makeService();
    prisma.charge.groupBy.mockResolvedValue([
      { studentId: 'a', _sum: { amount: D('1000.00') } },
    ]);
    prisma.payment.groupBy.mockResolvedValue([
      { studentId: 'a', _sum: { amount: D('1500.00') } }, // переплата 500
      { studentId: 'b', _sum: { amount: D('0.00') } },
    ]);

    const { data } = await service.summary();
    expect(data.debtorsCount).toBe(0);
    expect(data.totalDebt).toBe('0.00');
  });
});

describe('графики', () => {
  it('неизвестный тип графика → 400', async () => {
    const { service } = makeService();
    await expect(
      service.charts('bogus' as unknown as DashboardChartType),
    ).rejects.toThrow(BadRequestException);
  });

  it('некорректные даты → 400', async () => {
    const { service } = makeService();
    await expect(service.charts('checkins', '2026-13-99')).rejects.toThrow(BadRequestException);
    await expect(service.charts('checkins', 'вчера')).rejects.toThrow(BadRequestException);
    await expect(
      service.charts('checkins', '2026-10-01', '2026-09-01'),
    ).rejects.toThrow(BadRequestException);
  });

  it('checkins: заселения бакетируются по месяцам диапазона', async () => {
    const { service, prisma } = makeService();
    prisma.accommodation.findMany.mockResolvedValue([
      { checkInDate: new Date('2026-09-01T00:00:00.000Z') },
      { checkInDate: new Date('2026-09-15T00:00:00.000Z') },
      { checkInDate: new Date('2026-10-01T00:00:00.000Z') },
    ]);

    const { data } = await service.charts('checkins', '2026-09-01', '2026-10-31');
    expect(data.chart).toBe('checkins');
    if (data.chart !== 'checkins') throw new Error('не тот график');
    expect(data.points).toEqual([
      { period: '2026-09', count: 2 },
      { period: '2026-10', count: 1 },
    ]);
  });

  it('occupancy: снимок по корпусам (места/занято/заполненность)', async () => {
    const { service, prisma } = makeService();
    prisma.building.findMany.mockResolvedValue([{ id: 'b1', name: 'Корпус А' }]);
    prisma.room.findMany
      .mockResolvedValueOnce([{ capacity: 2, floor: { buildingId: 'b1' } }])
      .mockResolvedValueOnce([{ id: 'r1', floor: { buildingId: 'b1' } }]);
    prisma.accommodation.groupBy.mockResolvedValue([
      { roomId: 'r1', _count: { _all: 1 } },
    ]);

    const { data } = await service.charts('occupancy');
    if (data.chart !== 'occupancy') throw new Error('не тот график');
    expect(data.points).toEqual([
      { buildingId: 'b1', name: 'Корпус А', beds: 2, occupied: 1, free: 1, rate: 50 },
    ]);
  });

  it('payments: сумма POSTED-платежей по месяцам', async () => {
    const { service, prisma } = makeService();
    prisma.payment.findMany.mockResolvedValue([
      { paymentDate: new Date('2026-09-10T00:00:00.000Z'), amount: D('1000.00') },
      { paymentDate: new Date('2026-09-20T00:00:00.000Z'), amount: D('500.00') },
      { paymentDate: new Date('2026-11-05T00:00:00.000Z'), amount: D('1.00') },
    ]);

    const { data } = await service.charts('payments', '2026-09-01', '2026-11-30');
    if (data.chart !== 'payments') throw new Error('не тот график');
    expect(data.points).toEqual([
      { period: '2026-09', amount: '1500.00' },
      { period: '2026-10', amount: '0.00' },
      { period: '2026-11', amount: '1.00' },
    ]);
  });

  it('chargesVsPayments: эффективные начисления и оплаты по месяцам', async () => {
    const { service, prisma } = makeService();
    prisma.charge.findMany.mockResolvedValue([
      { id: 'c1', periodStart: new Date('2026-09-01T00:00:00.000Z'), amount: D('3000.00') },
    ]);
    prisma.financialAdjustment.groupBy.mockResolvedValue([
      { chargeId: 'c1', _sum: { amount: D('500.00') } },
    ]);
    prisma.payment.findMany.mockResolvedValue([
      { paymentDate: new Date('2026-09-10T00:00:00.000Z'), amount: D('1000.00') },
    ]);

    const { data } = await service.charts('chargesVsPayments', '2026-09-01', '2026-09-30');
    if (data.chart !== 'chargesVsPayments') throw new Error('не тот график');
    expect(data.points).toEqual([
      { period: '2026-09', charged: '2500.00', paid: '1000.00' },
    ]);
  });
});

describe('recent (последние события)', () => {
  it('limit ограничен 1–50 (по умолчанию 5)', async () => {
    const { service, prisma } = makeService();
    const takes = () =>
      prisma.accommodation.findMany.mock.calls.map(
        (call) => (call[0] as { take: number }).take,
      );

    await service.recent(); // findMany дважды: заселения и выселения
    expect(takes()).toEqual([5, 5]);

    await service.recent(999);
    expect(takes()).toEqual([5, 5, 50, 50]);

    await service.recent(0);
    expect(takes()).toEqual([5, 5, 50, 50, 1, 1]);
  });

  it('исключает события входа из административных операций', async () => {
    const { service, prisma } = makeService();
    prisma.auditLog.findMany.mockResolvedValue([
      {
        id: 'log1',
        action: 'STUDENT_CREATE',
        entityType: 'Student',
        description: 'Создан студент',
        timestamp: new Date('2026-12-01T10:00:00.000Z'),
        user: { username: 'admin' },
      },
    ]);

    const { data } = await service.recent(5);
    expect(data.adminOperations).toHaveLength(1);
    expect(data.adminOperations[0]).toEqual({
      id: 'log1',
      action: 'STUDENT_CREATE',
      entityType: 'Student',
      user: 'admin',
      description: 'Создан студент',
      timestamp: '2026-12-01T10:00:00.000Z',
    });

    const where = prisma.auditLog.findMany.mock.calls[0]?.[0] as {
      where: { action: { notIn: string[] } };
    };
    expect(where.where.action.notIn).toEqual([
      'AUTH_LOGIN',
      'AUTH_LOGOUT',
      'SETUP_FIRST_ADMIN',
    ]);
  });

  it('заселения отображаются с комнатой и корпусом', async () => {
    const { service, prisma } = makeService();
    prisma.accommodation.findMany.mockResolvedValue([
      {
        id: 'acc1',
        studentId: 's1',
        checkInDate: new Date('2026-09-01T00:00:00.000Z'),
        student: { lastName: 'Иванов', firstName: 'Иван', middleName: 'Иванович' },
        room: { number: '101', floor: { building: { name: 'Корпус А' } } },
      },
    ]);

    const { data } = await service.recent(5);
    expect(data.checkins).toEqual([
      {
        id: 'acc1',
        studentId: 's1',
        fullName: 'Иванов Иван Иванович',
        building: 'Корпус А',
        room: '101',
        checkInDate: '2026-09-01',
      },
    ]);
  });
});
