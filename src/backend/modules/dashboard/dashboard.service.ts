import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { toIsoDate, todayIso } from '../../common/utils/date';
import type {
  DashboardChartResult,
  DashboardChartType,
  DashboardRecent,
  DashboardSummary,
} from '../../../shared/types/dashboard';
import { debtorsCountFrom, studentDebtMap, totalDebtFrom } from '../finance/debt-aggregates';
import { fmtMoney } from '../finance/finance-common';
import { fullNameOf } from '../finance/finance-view';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** События входа/инициализации — не административные операции (ТЗ §11). */
const NON_ADMIN_AUDIT = ['AUTH_LOGIN', 'AUTH_LOGOUT', 'SETUP_FIRST_ADMIN'];
const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * Dashboard (API §16.15, ТЗ §11, этап Э8): карточки, 4 графика,
 * последние события — только агрегаты Backend, без демо-чисел.
 * Долг — общий агрегат R-D-64 (debt-aggregates).
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  /** GET /dashboard/summary — 7 карточек §11 ТЗ. */
  async summary(): Promise<{ data: DashboardSummary }> {
    const [totalStudents, currentResidents, rooms, occupiedByRoom, debtMap] =
      await Promise.all([
        this.prisma.student.count({ where: { status: 'ACTIVE' } }),
        this.prisma.accommodation.count({ where: { status: 'ACTIVE' } }),
        this.prisma.room.findMany({ select: { capacity: true } }),
        this.prisma.accommodation.groupBy({
          by: ['roomId'],
          where: { status: 'ACTIVE' },
          _count: { _all: true },
        }),
        studentDebtMap(this.prisma),
      ]);

    const totalBeds = rooms.reduce((sum, room) => sum + room.capacity, 0);
    const occupiedBeds = occupiedByRoom.reduce(
      (sum, row) => sum + row._count._all,
      0,
    );
    const occupiedRooms = occupiedByRoom.length;

    return {
      data: {
        totalStudents,
        currentResidents,
        freeBeds: Math.max(0, totalBeds - occupiedBeds),
        occupiedRooms,
        freeRooms: Math.max(0, rooms.length - occupiedRooms),
        debtorsCount: debtorsCountFrom(debtMap),
        totalDebt: fmtMoney(totalDebtFrom(debtMap)),
      },
    };
  }

  /**
   * GET /dashboard/charts?chart=… — 4 графика §11 ТЗ.
   * Диапазон по умолчанию — последние 12 месяцев; `occupancy` — снимок
   * текущего состояния (даты не применяются).
   */
  async charts(
    chart: DashboardChartType,
    dateFrom?: string | null,
    dateTo?: string | null,
  ): Promise<{ data: DashboardChartResult }> {
    const from = this.validDate(dateFrom, 'dateFrom');
    const to = this.validDate(dateTo, 'dateTo');
    if (from && to && from > to) {
      throw new BadRequestException('dateFrom не может быть позже dateTo.');
    }
    const range = resolveRange(from, to);

    switch (chart) {
      case 'checkins':
        return { data: { chart, points: await this.checkinsPoints(range) } };
      case 'occupancy':
        return { data: { chart, points: await this.occupancyPoints() } };
      case 'payments':
        return { data: { chart, points: await this.paymentsPoints(range) } };
      case 'chargesVsPayments':
        return {
          data: { chart, points: await this.chargesVsPaymentsPoints(range) },
        };
      default:
        throw new BadRequestException(
          'Неизвестный тип графика. Допустимо: checkins, occupancy, payments, chargesVsPayments.',
        );
    }
  }

  /** GET /dashboard/recent?limit= — последние заселения/выселения/платежи/операции. */
  async recent(limit?: number): Promise<{ data: DashboardRecent }> {
    const take = Math.min(Math.max(limit ?? 5, 1), 50);

    const [checkins, checkouts, payments, adminOperations] = await Promise.all([
      this.prisma.accommodation.findMany({
        where: { status: { in: ['ACTIVE', 'COMPLETED'] } },
        orderBy: { createdAt: 'desc' },
        take,
        include: ACC_INCLUDE,
      }),
      this.prisma.accommodation.findMany({
        where: { status: 'COMPLETED', checkOutDate: { not: null } },
        orderBy: [{ checkOutDate: 'desc' }, { updatedAt: 'desc' }],
        take,
        include: ACC_INCLUDE,
      }),
      this.prisma.payment.findMany({
        orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
        take,
        include: { student: { select: STUDENT_NAME } },
      }),
      this.prisma.auditLog.findMany({
        where: { action: { notIn: NON_ADMIN_AUDIT } },
        orderBy: { timestamp: 'desc' },
        take,
        include: { user: { select: { username: true } } },
      }),
    ]);

    return {
      data: {
        checkins: checkins.map((row) => ({
          id: row.id,
          studentId: row.studentId,
          fullName: fullNameOf(row.student),
          building: row.room.floor.building.name,
          room: row.room.number,
          checkInDate: toIsoDate(row.checkInDate),
        })),
        checkouts: checkouts.map((row) => ({
          id: row.id,
          studentId: row.studentId,
          fullName: fullNameOf(row.student),
          building: row.room.floor.building.name,
          room: row.room.number,
          checkOutDate: row.checkOutDate ? toIsoDate(row.checkOutDate) : '',
        })),
        payments: payments.map((row) => ({
          id: row.id,
          studentId: row.studentId,
          fullName: fullNameOf(row.student),
          amount: fmtMoney(row.amount),
          paymentDate: toIsoDate(row.paymentDate),
          method: row.method,
          status: row.status,
        })),
        adminOperations: adminOperations.map((row) => ({
          id: row.id,
          action: row.action,
          entityType: row.entityType,
          user: row.user?.username ?? null,
          description: row.description,
          timestamp: row.timestamp.toISOString(),
        })),
      },
    };
  }

  // ---------- графики ----------

  /** Динамика заселений: количество заселений по месяцам (checkInDate). */
  private async checkinsPoints(range: Range): Promise<{ period: string; count: number }[]> {
    const rows = await this.prisma.accommodation.findMany({
      where: { checkInDate: range.asDate },
      select: { checkInDate: true },
    });
    const counts = new Map<string, number>();
    for (const row of rows) {
      const bucket = toIsoDate(row.checkInDate).slice(0, 7);
      counts.set(bucket, (counts.get(bucket) ?? 0) + 1);
    }
    return range.buckets.map((period) => ({
      period,
      count: counts.get(period) ?? 0,
    }));
  }

  /** Загруженность корпусов — снимок на текущий момент. */
  private async occupancyPoints(): Promise<
    {
      buildingId: string;
      name: string;
      beds: number;
      occupied: number;
      free: number;
      rate: number;
    }[]
  > {
    const [buildings, rooms, occupiedByRoom] = await Promise.all([
      this.prisma.building.findMany({
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.room.findMany({
        select: { capacity: true, floor: { select: { buildingId: true } } },
      }),
      this.prisma.accommodation.groupBy({
        by: ['roomId'],
        where: { status: 'ACTIVE' },
        _count: { _all: true },
      }),
    ]);

    const occupiedByRoomMap = new Map(
      occupiedByRoom.map((row) => [row.roomId, row._count._all]),
    );
    const beds = new Map<string, number>();
    const occupied = new Map<string, number>();
    for (const building of buildings) {
      beds.set(building.id, 0);
      occupied.set(building.id, 0);
    }
    for (const room of rooms) {
      const id = room.floor.buildingId;
      beds.set(id, (beds.get(id) ?? 0) + room.capacity);
    }
    // комнаты из группировки — через связь floor→building
    if (occupiedByRoom.length > 0) {
      const roomIds = occupiedByRoom.map((row) => row.roomId);
      const roomRows = await this.prisma.room.findMany({
        where: { id: { in: roomIds } },
        select: { id: true, floor: { select: { buildingId: true } } },
      });
      const buildingByRoom = new Map(
        roomRows.map((row) => [row.id, row.floor.buildingId]),
      );
      for (const row of occupiedByRoom) {
        const buildingId = buildingByRoom.get(row.roomId);
        if (buildingId) {
          occupied.set(
            buildingId,
            (occupied.get(buildingId) ?? 0) + row._count._all,
          );
        }
      }
    }

    return buildings.map((building) => {
      const totalBeds = beds.get(building.id) ?? 0;
      const occupiedBeds = occupied.get(building.id) ?? 0;
      return {
        buildingId: building.id,
        name: building.name,
        beds: totalBeds,
        occupied: occupiedBeds,
        free: Math.max(0, totalBeds - occupiedBeds),
        rate: totalBeds > 0 ? round2((occupiedBeds * 100) / totalBeds) : 0,
      };
    });
  }

  /** Динамика платежей: Σ POSTED-платежей по месяцам. */
  private async paymentsPoints(
    range: Range,
  ): Promise<{ period: string; amount: string }[]> {
    const rows = await this.prisma.payment.findMany({
      where: { status: 'POSTED', paymentDate: range.asDate },
      select: { paymentDate: true, amount: true },
    });
    const sums = new Map<string, Prisma.Decimal>();
    for (const row of rows) {
      const bucket = toIsoDate(row.paymentDate).slice(0, 7);
      sums.set(bucket, (sums.get(bucket) ?? new Prisma.Decimal(0)).add(row.amount));
    }
    return range.buckets.map((period) => ({
      period,
      amount: fmtMoney(sums.get(period) ?? new Prisma.Decimal(0)),
    }));
  }

  /** Начисления (эффективные, R-D-64) и поступления по месяцам. */
  private async chargesVsPaymentsPoints(
    range: Range,
  ): Promise<{ period: string; charged: string; paid: string }[]> {
    const [charges, payments] = await Promise.all([
      this.prisma.charge.findMany({
        where: { status: 'ACTIVE', periodStart: range.asDate },
        select: { id: true, periodStart: true, amount: true },
      }),
      this.prisma.payment.findMany({
        where: { status: 'POSTED', paymentDate: range.asDate },
        select: { paymentDate: true, amount: true },
      }),
    ]);

    const adjusted = await this.adjustedByCharge(charges.map((c) => c.id));

    const chargedByMonth = new Map<string, Prisma.Decimal>();
    for (const charge of charges) {
      const bucket = toIsoDate(charge.periodStart).slice(0, 7);
      const effective = charge.amount.sub(adjusted.get(charge.id) ?? new Prisma.Decimal(0));
      chargedByMonth.set(
        bucket,
        (chargedByMonth.get(bucket) ?? new Prisma.Decimal(0)).add(effective),
      );
    }
    const paidByMonth = new Map<string, Prisma.Decimal>();
    for (const payment of payments) {
      const bucket = toIsoDate(payment.paymentDate).slice(0, 7);
      paidByMonth.set(
        bucket,
        (paidByMonth.get(bucket) ?? new Prisma.Decimal(0)).add(payment.amount),
      );
    }

    return range.buckets.map((period) => ({
      period,
      charged: fmtMoney(chargedByMonth.get(period) ?? new Prisma.Decimal(0)),
      paid: fmtMoney(paidByMonth.get(period) ?? new Prisma.Decimal(0)),
    }));
  }

  /** Σ CHARGE_CORRECTION/WRITE_OFF по начислениям (charge_effective). */
  private async adjustedByCharge(ids: string[]): Promise<Map<string, Prisma.Decimal>> {
    const map = new Map<string, Prisma.Decimal>();
    if (ids.length === 0) return map;
    const rows = await this.prisma.financialAdjustment.groupBy({
      by: ['chargeId'],
      where: { chargeId: { in: ids }, type: { in: ['CHARGE_CORRECTION', 'WRITE_OFF'] } },
      _sum: { amount: true },
    });
    for (const row of rows) {
      if (row.chargeId) map.set(row.chargeId, row._sum.amount ?? new Prisma.Decimal(0));
    }
    return map;
  }

  private validDate(value: string | null | undefined, field: string): string | null {
    if (value === undefined || value === null || value === '') return null;
    if (!DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
      throw new BadRequestException(`${field} должна быть в формате YYYY-MM-DD.`);
    }
    return value;
  }
}

const STUDENT_NAME = {
  lastName: true,
  firstName: true,
  middleName: true,
} as const;

const ACC_INCLUDE = {
  student: { select: STUDENT_NAME },
  room: {
    select: {
      number: true,
      floor: { select: { building: { select: { name: true } } } },
    },
  },
} as const;

interface Range {
  from: string;
  to: string;
  buckets: string[];
  asDate: { gte?: Date; lte?: Date };
}

/** Диапазон графика: заданный или последние 12 месяцев. */
function resolveRange(from: string | null, to: string | null): Range {
  const end = to ?? todayIso();
  const start = from ?? defaultStartFor(end);
  const [y1, m1] = start.split('-').map(Number);
  const [y2, m2] = end.split('-').map(Number);
  const buckets: string[] = [];
  let y = y1;
  let m = m1;
  while (y < y2 || (y === y2 && m <= m2)) {
    buckets.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (buckets.length >= 1200) break; // защита от экстремальных диапазонов
  }
  return {
    from: start,
    to: end,
    buckets,
    asDate: {
      gte: new Date(`${start}T00:00:00.000Z`),
      lte: new Date(`${end}T00:00:00.000Z`),
    },
  };
}

/** Первый день месяца за 12 месяцев до даты `endIso`. */
function defaultStartFor(endIso: string): string {
  const [y, m] = endIso.split('-').map(Number);
  return toIsoDate(new Date(Date.UTC(y, m - 1 - 11, 1)));
}
