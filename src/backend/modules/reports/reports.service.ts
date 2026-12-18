import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toIsoDate, todayIso } from '../../common/utils/date';
import { parseSortParam, type ParsedSort } from '../../common/utils/query';
import {
  chargeAmountsFor,
  chargePaymentStatus,
  fmtMoney,
} from '../finance/finance-common';
import { fullNameOf } from '../finance/finance-view';
import {
  studentDebtMap,
  studentFinanceTotals,
  totalDebtFrom,
} from '../finance/debt-aggregates';
import { FinanceAnalyticsService } from '../finance/finance-analytics.service';
import { financialHistoryItems } from '../students/student-view';
import { renderPdf } from './export/pdf-export';
import { renderXlsx } from './export/xlsx-export';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  ReportColumn,
  ReportExportFormat,
  ReportPreview,
  ReportRow,
  ReportScope,
  ReportType,
} from '../../../shared/types/reports';
import type { ExportQueryDto, ReportQueryDto } from './dto/report.query';

const SCOPES: ReportScope[] = ['students', 'rooms', 'accommodations', 'finance'];

const TYPES: Record<ReportScope, ReportType[]> = {
  students: ['all', 'residents', 'archived', 'groups'],
  rooms: ['list', 'occupancy', 'free', 'buildings'],
  accommodations: ['checkins', 'checkouts', 'relocations', 'studentHistory'],
  finance: ['charges', 'payments', 'debts', 'studentHistory', 'summary'],
};

const DEFAULT_TYPE: Record<ReportScope, ReportType> = {
  students: 'all',
  rooms: 'list',
  accommodations: 'checkins',
  finance: 'charges',
};

/**
 * R-D-66 (Q-USER-02): COMMANDANT — students{all,residents},
 * rooms{list,occupancy}, accommodations (все типы); finance — только A.
 */
const C_TYPES: Record<ReportScope, ReportType[]> = {
  students: ['all', 'residents'],
  rooms: ['list', 'occupancy'],
  accommodations: ['checkins', 'checkouts', 'relocations', 'studentHistory'],
  finance: [],
};

/** Типы с фильтром периода dateFrom/dateTo (для остальных — 400). */
const PERIOD_TYPES = new Set<string>([
  'accommodations:checkins',
  'accommodations:checkouts',
  'accommodations:relocations',
  'accommodations:studentHistory',
  'finance:charges',
  'finance:payments',
  'finance:studentHistory',
  'finance:summary',
]);

/** Допустимые значения status по сочетанию scope:type (иначе — 400). */
function statusAllowedFor(scope: ReportScope, type: ReportType): Set<string> | null {
  if (scope === 'finance') {
    return type === 'payments' ? new Set(['POSTED', 'REVERSED']) : null;
  }
  if (scope === 'students') {
    if (type === 'archived') return new Set(['ARCHIVED']);
    if (type === 'groups') return new Set(['ACTIVE', 'ARCHIVED']);
    return new Set(['ACTIVE', 'ARCHIVED']);
  }
  if (scope === 'rooms') {
    return type === 'buildings'
      ? null
      : new Set(['AVAILABLE', 'MAINTENANCE', 'CLOSED']);
  }
  if (type === 'relocations') return null;
  return new Set(['ACTIVE', 'COMPLETED', 'CANCELLED']);
}

/** Денежные/числовые колонки с итоговой строкой (где это уместно, ТЗ §10.1). */
const TOTALS_KEYS: Record<string, string[]> = {
  'finance:charges': ['amount', 'effective', 'allocated'],
  'finance:payments': ['amount'],
  'finance:debts': ['charged', 'paid', 'debt'],
  'rooms:free': ['free'],
  'students:groups': ['total', 'residents'],
};

const TITLES: Record<string, string> = {
  'students:all': 'Общий список студентов',
  'students:residents': 'Список проживающих студентов',
  'students:archived': 'Список архивных студентов',
  'students:groups': 'Студенты по группам',
  'rooms:list': 'Список комнат',
  'rooms:occupancy': 'Занятость комнат',
  'rooms:free': 'Свободные места',
  'rooms:buildings': 'Состояние корпусов',
  'accommodations:checkins': 'Заселения за период',
  'accommodations:checkouts': 'Выселения за период',
  'accommodations:relocations': 'Переселения',
  'accommodations:studentHistory': 'История проживания студента',
  'finance:charges': 'Начисления за период',
  'finance:payments': 'Платежи за период',
  'finance:debts': 'Задолженности',
  'finance:studentHistory': 'Финансовая история студента',
  'finance:summary': 'Сводный финансовый отчёт',
};

const DEFAULT_SORT: Record<string, ParsedSort> = {
  'students:all': { field: 'fullName', direction: 'asc' },
  'students:residents': { field: 'fullName', direction: 'asc' },
  'students:archived': { field: 'archivedAt', direction: 'desc' },
  'students:groups': { field: 'studentGroup', direction: 'asc' },
  'rooms:list': { field: 'building', direction: 'asc' },
  'rooms:occupancy': { field: 'building', direction: 'asc' },
  'rooms:free': { field: 'free', direction: 'desc' },
  'rooms:buildings': { field: 'building', direction: 'asc' },
  'accommodations:checkins': { field: 'checkInDate', direction: 'desc' },
  'accommodations:checkouts': { field: 'checkOutDate', direction: 'desc' },
  'accommodations:relocations': { field: 'date', direction: 'desc' },
  'accommodations:studentHistory': { field: 'checkInDate', direction: 'asc' },
  'finance:charges': { field: 'periodFrom', direction: 'asc' },
  'finance:payments': { field: 'paymentDate', direction: 'desc' },
  'finance:debts': { field: 'debt', direction: 'desc' },
  'finance:studentHistory': { field: 'date', direction: 'asc' },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const STUDENT_NAME = { lastName: true, firstName: true, middleName: true } as const;

const ACC_INCLUDE = {
  student: { select: STUDENT_NAME },
  room: {
    select: {
      number: true,
      floor: { select: { floorNumber: true, building: { select: { name: true } } } },
    },
  },
} as const;

const STUDENT_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Активен',
  ARCHIVED: 'Архив',
};
const ROOM_CONDITION_LABEL: Record<string, string> = {
  AVAILABLE: 'Свободна',
  MAINTENANCE: 'На ремонте',
  CLOSED: 'Закрыта',
};
const BUILDING_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Активен',
  INACTIVE: 'Неактивен',
};
const ACC_STATUS_LABEL: Record<string, string> = {
  ACTIVE: 'Активно',
  COMPLETED: 'Завершено',
  CANCELLED: 'Отменено',
};
const PAYMENT_STATUS_LABEL: Record<string, string> = {
  POSTED: 'Проведён',
  REVERSED: 'Отменён',
};
const METHOD_LABEL: Record<string, string> = {
  CASH: 'Наличные',
  BANK_TRANSFER: 'Банковский перевод',
};
const CHARGE_TYPE_LABEL: Record<string, string> = { AUTO: 'Авто', MANUAL: 'Ручное' };
const PAY_STATUS_LABEL: Record<string, string> = {
  open: 'Не оплачено',
  partial: 'Частично оплачено',
  paid: 'Оплачено',
};
const HISTORY_KIND_LABEL: Record<string, string> = {
  CHARGE: 'Начисление',
  PAYMENT: 'Платёж',
  ADJUSTMENT: 'Корректировка',
};
const DEBT_EFFECT_LABEL: Record<string, string> = {
  '+': 'Увеличивает долг',
  '-': 'Уменьшает долг',
  '0': 'Без изменений',
};

interface ReportCtx {
  scope: ReportScope;
  type: ReportType;
  key: string;
  dateFrom: string | null;
  dateTo: string | null;
  buildingId?: string;
  status?: string;
  groupId?: string;
  studentId?: string;
}

export interface ReportExportResult {
  buffer: Buffer;
  filename: string;
  contentType: string;
}

/**
 * Отчёты (API §16.16, ТЗ §10): предпросмотр JSON `{columns, rows}` и
 * экспорт PDF/XLSX теми же данными (ТЗ §10.1 — фильтры идентичны).
 * Права: A — все отчёты; C — только разрешённые типы (R-D-66, проверка
 * на Backend); finance — исключительно A (R-D-59).
 */
@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly analytics: FinanceAnalyticsService,
  ) {}

  /** GET /reports/:scope — предпросмотр. */
  async preview(
    scopeRaw: string,
    query: ReportQueryDto,
    user: AuthUser,
  ): Promise<{ data: ReportPreview }> {
    const ctx = this.validate(scopeRaw, query, user);
    const columns = columnsFor(ctx.scope, ctx.type);
    const sort =
      parseSortParam(query.sort, new Set(columns.map((c) => c.key))) ??
      DEFAULT_SORT[ctx.key];

    const { rows, totals } = await this.buildRows(ctx);
    if (sort) sortRows(rows, columns, sort);

    return {
      data: {
        scope: ctx.scope,
        type: ctx.type,
        columns,
        rows,
        meta: {
          total: rows.length,
          dateFrom: ctx.dateFrom,
          dateTo: ctx.dateTo,
          generatedAt: new Date().toISOString(),
          title: TITLES[ctx.key],
          totals,
        },
      },
    };
  }

  /** GET /reports/:scope/export — файл (те же данные, что предпросмотр). */
  async export(
    scopeRaw: string,
    query: ExportQueryDto,
    user: AuthUser,
  ): Promise<ReportExportResult> {
    const { data: preview } = await this.preview(scopeRaw, query, user);
    const format: ReportExportFormat = query.format;
    const buffer = format === 'pdf' ? await renderPdf(preview) : await renderXlsx(preview);
    const filename = `report-${preview.scope}-${preview.type}-${todayIso()}.${format}`;

    await this.audit.log({
      userId: user.id,
      action: 'REPORT_EXPORT',
      entityType: 'Report',
      description: `${preview.meta.title} (${format})`,
      newValues: {
        scope: preview.scope,
        type: preview.type,
        format,
        dateFrom: preview.meta.dateFrom,
        dateTo: preview.meta.dateTo,
        rows: preview.meta.total,
      },
    });

    return {
      buffer,
      filename,
      contentType:
        format === 'pdf'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }

  // ---------- валидация ----------

  private validate(scopeRaw: string, query: ReportQueryDto, user: AuthUser): ReportCtx {
    if (!SCOPES.includes(scopeRaw as ReportScope)) {
      throw new BadRequestException(
        `Неизвестный раздел отчёта. Допустимо: ${SCOPES.join(', ')}.`,
      );
    }
    const scope = scopeRaw as ReportScope;
    const rawType = query.type ?? DEFAULT_TYPE[scope];
    if (!TYPES[scope].includes(rawType as ReportType)) {
      throw new BadRequestException(
        `Некорректный type для раздела «${scope}». Допустимо: ${TYPES[scope].join(', ')}.`,
      );
    }
    const type = rawType as ReportType;

    // Права (R-D-66): C — только разрешённые типы; finance — только A (R-D-59)
    if (user.role !== 'ADMIN') {
      if (scope === 'finance') {
        throw new ForbiddenException(
          'Финансовые отчёты доступны только администратору.',
        );
      }
      if (!C_TYPES[scope].includes(type)) {
        throw new ForbiddenException('Отчёт недоступен для вашей роли.');
      }
    }

    const key = `${scope}:${type}`;
    const dateFrom = this.validDate(query.dateFrom, 'dateFrom');
    const dateTo = this.validDate(query.dateTo, 'dateTo');
    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw new BadRequestException('dateFrom не может быть позже dateTo.');
    }
    if ((dateFrom || dateTo) && !PERIOD_TYPES.has(key)) {
      throw new BadRequestException(
        'Фильтры dateFrom/dateTo не поддерживаются для этого отчёта.',
      );
    }

    if (query.status) {
      const allowed = statusAllowedFor(scope, type);
      if (!allowed || !allowed.has(query.status)) {
        throw new BadRequestException(
          `Фильтр status не поддерживается для этого отчёта. Допустимо: ${
            allowed ? [...allowed].join(', ') : 'нет значений'
          }.`,
        );
      }
    }

    if (query.groupId && scope !== 'students') {
      throw new BadRequestException(
        'Фильтр groupId поддерживается только для отчётов о студентах.',
      );
    }

    if (query.buildingId) {
      const allowed =
        scope === 'rooms' ||
        scope === 'accommodations' ||
        (scope === 'students' && type === 'residents');
      if (!allowed) {
        throw new BadRequestException(
          'Фильтр buildingId не поддерживается для этого отчёта.',
        );
      }
      if (!UUID_RE.test(query.buildingId)) {
        throw new BadRequestException('Некорректный buildingId.');
      }
    }

    if (query.studentId) {
      const allowed =
        (scope === 'accommodations' || scope === 'finance') && type !== 'summary';
      if (!allowed) {
        throw new BadRequestException(
          'Фильтр studentId не поддерживается для этого отчёта.',
        );
      }
      if (!UUID_RE.test(query.studentId)) {
        throw new BadRequestException('Некорректный studentId.');
      }
    }
    if (type === 'studentHistory' && !query.studentId) {
      throw new BadRequestException(
        'Для отчёта по истории студента обязателен фильтр studentId.',
      );
    }

    return {
      scope,
      type,
      key,
      dateFrom,
      dateTo,
      buildingId: query.buildingId,
      status: query.status,
      groupId: query.groupId,
      studentId: query.studentId,
    };
  }

  // ---------- сборка данных ----------

  private async buildRows(
    ctx: ReportCtx,
  ): Promise<{ rows: ReportRow[]; totals: Record<string, string> | null }> {
    let rows: ReportRow[];

    switch (ctx.key) {
      case 'students:all':
        rows = await this.studentsAll(ctx);
        break;
      case 'students:residents':
        rows = await this.studentsResidents(ctx);
        break;
      case 'students:archived':
        rows = await this.studentsArchived(ctx);
        break;
      case 'students:groups':
        rows = await this.studentsGroups(ctx);
        break;
      case 'rooms:list':
      case 'rooms:occupancy':
      case 'rooms:free':
        rows = await this.roomsReport(ctx);
        break;
      case 'rooms:buildings':
        rows = await this.buildingsReport(ctx);
        break;
      case 'accommodations:checkins':
      case 'accommodations:checkouts':
      case 'accommodations:studentHistory':
        rows = await this.accommodationsReport(ctx);
        break;
      case 'accommodations:relocations':
        rows = await this.relocationsReport(ctx);
        break;
      case 'finance:charges':
        rows = await this.financeCharges(ctx);
        break;
      case 'finance:payments':
        rows = await this.financePayments(ctx);
        break;
      case 'finance:debts':
        rows = await this.financeDebts(ctx);
        break;
      case 'finance:studentHistory':
        rows = await this.financeStudentHistory(ctx);
        break;
      case 'finance:summary':
        rows = await this.financeSummary(ctx);
        break;
      default:
        throw new BadRequestException('Неизвестный тип отчёта.');
    }

    const totalsKeys = TOTALS_KEYS[ctx.key];
    const totals = totalsKeys
      ? computeTotals(totalsKeys, rows, columnsFor(ctx.scope, ctx.type))
      : null;
    return { rows, totals };
  }

  private async studentsAll(ctx: ReportCtx): Promise<ReportRow[]> {
    const students = await this.prisma.student.findMany({
      where: {
        ...(ctx.status ? { status: ctx.status as 'ACTIVE' | 'ARCHIVED' } : {}),
        ...(ctx.groupId ? { studentGroup: ctx.groupId } : {}),
      },
    });
    const rooms = await this.activeRoomsMap(students.map((s) => s.id));
    return students.map((s) => {
      const room = rooms.get(s.id);
      return {
        fullName: fullNameOf(s),
        studentGroup: s.studentGroup,
        faculty: s.faculty,
        phone: s.phone,
        status: STUDENT_STATUS_LABEL[s.status] ?? s.status,
        birthDate: s.birthDate ? toIsoDate(s.birthDate) : null,
        room: room ? room.room : null,
      };
    });
  }

  private async studentsResidents(ctx: ReportCtx): Promise<ReportRow[]> {
    const accommodations = await this.prisma.accommodation.findMany({
      where: {
        status: 'ACTIVE',
        ...(ctx.status ? { student: { status: ctx.status as 'ACTIVE' | 'ARCHIVED' } } : {}),
        ...(ctx.groupId ? { student: { studentGroup: ctx.groupId } } : {}),
        ...(ctx.buildingId
          ? { room: { floor: { buildingId: ctx.buildingId } } }
          : {}),
      },
      include: {
        student: { select: { ...STUDENT_NAME, studentGroup: true, phone: true } },
        room: ACC_INCLUDE.room,
      },
    });
    return accommodations.map((acc) => ({
      fullName: fullNameOf(acc.student),
      studentGroup: acc.student.studentGroup,
      phone: acc.student.phone,
      building: acc.room.floor.building.name,
      floor: acc.room.floor.floorNumber,
      room: acc.room.number,
      checkInDate: toIsoDate(acc.checkInDate),
    }));
  }

  private async studentsArchived(ctx: ReportCtx): Promise<ReportRow[]> {
    const students = await this.prisma.student.findMany({
      where: {
        status: 'ARCHIVED',
        ...(ctx.groupId ? { studentGroup: ctx.groupId } : {}),
      },
    });
    return students.map((s) => ({
      fullName: fullNameOf(s),
      studentGroup: s.studentGroup,
      phone: s.phone,
      archivedAt: toIsoDate(s.updatedAt),
    }));
  }

  private async studentsGroups(ctx: ReportCtx): Promise<ReportRow[]> {
    const students = await this.prisma.student.findMany({
      where: {
        status: 'ACTIVE',
        ...(ctx.groupId ? { studentGroup: ctx.groupId } : {}),
      },
      select: { id: true, studentGroup: true },
    });
    const residents = await this.prisma.accommodation.findMany({
      where: { status: 'ACTIVE', studentId: { in: students.map((s) => s.id) } },
      select: { studentId: true },
    });
    const residentIds = new Set(residents.map((r) => r.studentId));

    const groups = new Map<string, { total: number; residents: number }>();
    for (const student of students) {
      const name = student.studentGroup ?? 'Без группы';
      const entry = groups.get(name) ?? { total: 0, residents: 0 };
      entry.total += 1;
      if (residentIds.has(student.id)) entry.residents += 1;
      groups.set(name, entry);
    }
    return [...groups.entries()].map(([name, entry]) => ({
      studentGroup: name,
      total: entry.total,
      residents: entry.residents,
    }));
  }

  private async roomsReport(ctx: ReportCtx): Promise<ReportRow[]> {
    const rooms = await this.prisma.room.findMany({
      where: {
        ...(ctx.buildingId ? { floor: { buildingId: ctx.buildingId } } : {}),
        ...(ctx.status
          ? { condition: ctx.status as 'AVAILABLE' | 'MAINTENANCE' | 'CLOSED' }
          : {}),
      },
      include: {
        floor: { include: { building: { select: { name: true } } } },
      },
    });
    const occupiedByRoom = await this.prisma.accommodation.groupBy({
      by: ['roomId'],
      where: { status: 'ACTIVE' },
      _count: { _all: true },
    });
    const occupiedMap = new Map(
      occupiedByRoom.map((row) => [row.roomId, row._count._all]),
    );

    const all = rooms.map((room) => {
      const occupied = occupiedMap.get(room.id) ?? 0;
      const free = Math.max(0, room.capacity - occupied);
      return {
        building: room.floor.building.name,
        floor: room.floor.floorNumber,
        number: room.number,
        capacity: room.capacity,
        roomType: room.roomType,
        condition: ROOM_CONDITION_LABEL[room.condition] ?? room.condition,
        occupied,
        free,
        rate: room.capacity > 0 ? Math.round((occupied * 100) / room.capacity * 100) / 100 : 0,
        _roomId: room.id,
      };
    });

    switch (ctx.type) {
      case 'list':
        return all.map(({ building, floor, number, capacity, roomType, condition }) => ({
          building,
          floor,
          number,
          capacity,
          roomType,
          condition,
        }));
      case 'occupancy':
        return all.map(({ building, floor, number, capacity, occupied, free, rate }) => ({
          building,
          floor,
          number,
          capacity,
          occupied,
          free,
          rate,
        }));
      case 'free':
        return all
          .filter((row) => row.free > 0)
          .map(({ building, floor, number, free }) => ({ building, floor, number, free }));
      default:
        return [];
    }
  }

  private async buildingsReport(ctx: ReportCtx): Promise<ReportRow[]> {
    const buildings = await this.prisma.building.findMany({
      where: ctx.buildingId ? { id: ctx.buildingId } : {},
      include: {
        dormitory: { select: { name: true } },
        floors: { include: { rooms: { select: { id: true, capacity: true } } } },
      },
      orderBy: { name: 'asc' },
    });
    const allRoomIds = buildings.flatMap((b) =>
      b.floors.flatMap((f) => f.rooms.map((r) => r.id)),
    );
    const occupiedByRoom = await this.prisma.accommodation.groupBy({
      by: ['roomId'],
      where: { status: 'ACTIVE', roomId: { in: allRoomIds } },
      _count: { _all: true },
    });
    const occupiedMap = new Map(
      occupiedByRoom.map((row) => [row.roomId, row._count._all]),
    );

    return buildings.map((building) => {
      const rooms = building.floors.flatMap((f) => f.rooms);
      const beds = rooms.reduce((sum, room) => sum + room.capacity, 0);
      const occupied = rooms.reduce(
        (sum, room) => sum + (occupiedMap.get(room.id) ?? 0),
        0,
      );
      return {
        dormitory: building.dormitory.name,
        building: building.name,
        status: BUILDING_STATUS_LABEL[building.status] ?? building.status,
        floors: building.floors.length,
        rooms: rooms.length,
        beds,
        occupied,
        free: Math.max(0, beds - occupied),
        rate: beds > 0 ? Math.round((occupied * 100) / beds * 100) / 100 : 0,
      };
    });
  }

  private async accommodationsReport(ctx: ReportCtx): Promise<ReportRow[]> {
    const range =
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const where = {
      ...(ctx.status
        ? { status: ctx.status as 'ACTIVE' | 'COMPLETED' | 'CANCELLED' }
        : {}),
      ...(ctx.studentId ? { studentId: ctx.studentId } : {}),
      ...(ctx.buildingId ? { room: { floor: { buildingId: ctx.buildingId } } } : {}),
    };

    if (ctx.type === 'checkouts') {
      const rows = await this.prisma.accommodation.findMany({
        where: {
          ...where,
          status: (ctx.status as 'ACTIVE' | 'COMPLETED' | 'CANCELLED') ?? 'COMPLETED',
          checkOutDate: { not: null },
          ...(range ? { checkOutDate: range } : {}),
        },
        include: ACC_INCLUDE,
      });
      return rows.map((acc) => ({
        fullName: fullNameOf(acc.student),
        building: acc.room.floor.building.name,
        floor: acc.room.floor.floorNumber,
        room: acc.room.number,
        checkInDate: toIsoDate(acc.checkInDate),
        checkOutDate: acc.checkOutDate ? toIsoDate(acc.checkOutDate) : null,
      }));
    }

    if (ctx.type === 'studentHistory') {
      const rows = await this.prisma.accommodation.findMany({
        where: {
          ...where,
          ...(range ? { checkInDate: range } : {}),
        },
        include: ACC_INCLUDE,
        orderBy: { checkInDate: 'asc' },
      });
      return rows.map((acc) => ({
        building: acc.room.floor.building.name,
        floor: acc.room.floor.floorNumber,
        room: acc.room.number,
        checkInDate: toIsoDate(acc.checkInDate),
        checkOutDate: acc.checkOutDate ? toIsoDate(acc.checkOutDate) : null,
        status: ACC_STATUS_LABEL[acc.status] ?? acc.status,
      }));
    }

    // checkins
    const rows = await this.prisma.accommodation.findMany({
      where: { ...where, ...(range ? { checkInDate: range } : {}) },
      include: ACC_INCLUDE,
    });
    return rows.map((acc) => ({
      fullName: fullNameOf(acc.student),
      building: acc.room.floor.building.name,
      floor: acc.room.floor.floorNumber,
      room: acc.room.number,
      checkInDate: toIsoDate(acc.checkInDate),
      status: ACC_STATUS_LABEL[acc.status] ?? acc.status,
    }));
  }

  private async relocationsReport(ctx: ReportCtx): Promise<ReportRow[]> {
    const range =
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const audits = await this.prisma.auditLog.findMany({
      where: {
        action: 'ACCOMMODATION_RELOCATE',
        ...(range ? { timestamp: range } : {}),
      },
      orderBy: { timestamp: 'desc' },
      include: { user: { select: { username: true } } },
    });
    if (audits.length === 0) return [];

    const newIds = audits
      .map((a) => a.entityId)
      .filter((id): id is string => typeof id === 'string');
    const accommodations = await this.prisma.accommodation.findMany({
      where: { id: { in: newIds } },
      include: ACC_INCLUDE,
    });
    const accById = new Map(accommodations.map((a) => [a.id, a]));

    const oldRoomIds = [
      ...new Set(
        audits
          .map((a) => roomIdOf(a.previousValues))
          .filter((id): id is string => typeof id === 'string'),
      ),
    ];
    const oldRooms = await this.prisma.room.findMany({
      where: { id: { in: oldRoomIds } },
      include: { floor: { include: { building: { select: { name: true } } } } },
    });
    const oldRoomById = new Map(oldRooms.map((r) => [r.id, r]));

    const rows: ReportRow[] = [];
    for (const audit of audits) {
      const acc = audit.entityId ? accById.get(audit.entityId) : undefined;
      if (!acc) continue;
      if (ctx.studentId && acc.studentId !== ctx.studentId) continue;
      if (
        ctx.buildingId &&
        acc.room.floor.building.name &&
        !(await this.isBuildingOf(acc.room, ctx.buildingId))
      ) {
        continue;
      }
      const oldRoom = oldRoomById.get(roomIdOf(audit.previousValues) ?? '');
      rows.push({
        fullName: fullNameOf(acc.student),
        fromRoom: oldRoom
          ? `${oldRoom.floor.building.name}, ${oldRoom.number}`
          : null,
        toRoom: `${acc.room.floor.building.name}, ${acc.room.number}`,
        date:
          stringOf(audit.newValues, 'checkInDate') ?? toIsoDate(audit.timestamp),
        actor: audit.user?.username ?? null,
      });
    }
    return rows;
  }

  private async isBuildingOf(
    room: { floor: { building: { name: string } } },
    buildingId: string,
  ): Promise<boolean> {
    const building = await this.prisma.building.findUnique({
      where: { id: buildingId },
      select: { name: true },
    });
    return !!building && building.name === room.floor.building.name;
  }

  private async financeCharges(ctx: ReportCtx): Promise<ReportRow[]> {
    const range =
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const charges = await this.prisma.charge.findMany({
      where: {
        status: 'ACTIVE',
        ...(ctx.studentId ? { studentId: ctx.studentId } : {}),
        ...(range ? { periodStart: range } : {}),
      },
      include: { student: { select: STUDENT_NAME } },
    });
    const amounts = await chargeAmountsFor(
      this.prisma,
      charges.map((c) => c.id),
    );

    return charges.map((charge) => {
      const entry = amounts.get(charge.id);
      const adjusted = entry?.adjusted ?? new Prisma.Decimal(0);
      const allocated = entry?.allocated ?? new Prisma.Decimal(0);
      const effective = charge.amount.sub(adjusted);
      return {
        fullName: fullNameOf(charge.student),
        tariff: charge.tariffNameSnapshot,
        periodFrom: toIsoDate(charge.periodStart),
        periodTo: toIsoDate(charge.periodEnd),
        chargeType: CHARGE_TYPE_LABEL[charge.type] ?? charge.type,
        amount: fmtMoney(charge.amount),
        effective: fmtMoney(effective),
        allocated: fmtMoney(allocated),
        paymentStatus:
          PAY_STATUS_LABEL[chargePaymentStatus(effective, allocated)] ??
          chargePaymentStatus(effective, allocated),
      };
    });
  }

  private async financePayments(ctx: ReportCtx): Promise<ReportRow[]> {
    const range =
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const payments = await this.prisma.payment.findMany({
      where: {
        ...(ctx.studentId ? { studentId: ctx.studentId } : {}),
        ...(ctx.status ? { status: ctx.status as 'POSTED' | 'REVERSED' } : {}),
        ...(range ? { paymentDate: range } : {}),
      },
      include: { student: { select: STUDENT_NAME } },
    });

    return payments.map((payment) => ({
      fullName: fullNameOf(payment.student),
      paymentDate: toIsoDate(payment.paymentDate),
      method: METHOD_LABEL[payment.method] ?? payment.method,
      status: PAYMENT_STATUS_LABEL[payment.status] ?? payment.status,
      amount: fmtMoney(payment.amount),
    }));
  }

  private async financeDebts(ctx: ReportCtx): Promise<ReportRow[]> {
    const totals = await studentFinanceTotals(this.prisma);
    const ids = ctx.studentId ? [ctx.studentId] : [...totals.keys()];
    if (ids.length === 0) return [];

    const students = await this.prisma.student.findMany({
      where: { id: { in: ids } },
      select: { id: true, lastName: true, firstName: true, middleName: true },
    });
    const zero = () => new Prisma.Decimal(0);

    const rows: ReportRow[] = [];
    for (const student of students) {
      const entry = totals.get(student.id);
      const debt = entry?.debt ?? zero();
      if (!ctx.studentId && !debt.gt(0)) continue;
      rows.push({
        fullName: fullNameOf(student),
        charged: fmtMoney(entry?.charged ?? zero()),
        paid: fmtMoney(entry?.paid ?? zero()),
        debt: fmtMoney(debt),
      });
    }
    return rows;
  }

  private async financeStudentHistory(ctx: ReportCtx): Promise<ReportRow[]> {
    const rangeFor = (field: 'periodStart' | 'paymentDate' | 'adjustmentDate') =>
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const studentId = ctx.studentId as string;
    const exists = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true },
    });
    if (!exists) throw new BadRequestException('Студент не найден.');

    const [charges, payments, adjustments] = await this.prisma.$transaction([
      this.prisma.charge.findMany({
        where: { studentId, ...(rangeFor('periodStart') ? { periodStart: rangeFor('periodStart') } : {}) },
        orderBy: { periodStart: 'asc' },
      }),
      this.prisma.payment.findMany({
        where: { studentId, ...(rangeFor('paymentDate') ? { paymentDate: rangeFor('paymentDate') } : {}) },
        orderBy: { paymentDate: 'asc' },
      }),
      this.prisma.financialAdjustment.findMany({
        where: {
          studentId,
          ...(rangeFor('adjustmentDate')
            ? { adjustmentDate: rangeFor('adjustmentDate') }
            : {}),
        },
        orderBy: { adjustmentDate: 'asc' },
      }),
    ]);

    return financialHistoryItems(charges, payments, adjustments).map((item) => ({
      date: item.date,
      kind: HISTORY_KIND_LABEL[item.kind] ?? item.kind,
      label: item.label,
      amount: item.amount,
      debtEffect: DEBT_EFFECT_LABEL[item.debtEffect] ?? item.debtEffect,
    }));
  }

  private async financeSummary(ctx: ReportCtx): Promise<ReportRow[]> {
    const range =
      ctx.dateFrom || ctx.dateTo
        ? {
            ...(ctx.dateFrom
              ? { gte: new Date(`${ctx.dateFrom}T00:00:00.000Z`) }
              : {}),
            ...(ctx.dateTo ? { lte: new Date(`${ctx.dateTo}T00:00:00.000Z`) } : {}),
          }
        : undefined;

    const [analytics, refunds, debtMap] = await Promise.all([
      this.analytics.get(ctx.dateFrom, ctx.dateTo),
      this.prisma.financialAdjustment.aggregate({
        where: { type: 'REFUND', ...(range ? { adjustmentDate: range } : {}) },
        _sum: { amount: true },
      }),
      studentDebtMap(this.prisma),
    ]);
    const a = analytics.data;

    return [
      { metric: 'Начислено за период', amount: a.chargedInPeriod, count: null },
      { metric: 'Оплачено за период', amount: a.paidInPeriod, count: null },
      {
        metric: 'Возвраты за период',
        amount: fmtMoney(refunds._sum.amount ?? new Prisma.Decimal(0)),
        count: null,
      },
      { metric: 'Общая задолженность', amount: fmtMoney(totalDebtFrom(debtMap)), count: null },
      { metric: 'Должников (всего)', amount: null, count: a.debtorsCount },
      {
        metric: 'Частично оплативших (всего)',
        amount: null,
        count: a.partiallyPaidCount,
      },
    ];
  }

  // ---------- вспомогательные ----------

  /** `YYYY-MM-DD` без времени; иначе — 400 (дублирует DTO, защита вглубь). */
  private validDate(value: string | undefined, field: string): string | null {
    if (value === undefined || value === '') return null;
    if (!DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))) {
      throw new BadRequestException(`${field} должна быть в формате YYYY-MM-DD.`);
    }
    return value;
  }

  /** Комната активного проживания студентов: studentId → { building, floor, room }. */
  private async activeRoomsMap(
    studentIds: string[],
  ): Promise<
    Map<string, { building: string; floor: number; room: string }>
  > {
    const map = new Map<string, { building: string; floor: number; room: string }>();
    if (studentIds.length === 0) return map;
    const rows = await this.prisma.accommodation.findMany({
      where: { studentId: { in: studentIds }, status: 'ACTIVE' },
      include: ACC_INCLUDE,
    });
    for (const row of rows) {
      map.set(row.studentId, {
        building: row.room.floor.building.name,
        floor: row.room.floor.floorNumber,
        room: row.room.number,
      });
    }
    return map;
  }
}

// ---------- чистые функции (юнит-тесты) ----------

const C = (key: string, label: string, type: ReportColumn['type']): ReportColumn => ({
  key,
  label,
  type,
});

/** Колонки отчёта по scope:type (ТЗ §10). */
export function columnsFor(scope: ReportScope, type: ReportType): ReportColumn[] {
  switch (`${scope}:${type}`) {
    case 'students:all':
      return [
        C('fullName', 'ФИО', 'string'),
        C('studentGroup', 'Группа', 'string'),
        C('faculty', 'Факультет', 'string'),
        C('phone', 'Телефон', 'string'),
        C('status', 'Статус', 'string'),
        C('birthDate', 'Дата рождения', 'date'),
        C('room', 'Комната', 'string'),
      ];
    case 'students:residents':
      return [
        C('fullName', 'ФИО', 'string'),
        C('studentGroup', 'Группа', 'string'),
        C('phone', 'Телефон', 'string'),
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('room', 'Комната', 'string'),
        C('checkInDate', 'Дата заселения', 'date'),
      ];
    case 'students:archived':
      return [
        C('fullName', 'ФИО', 'string'),
        C('studentGroup', 'Группа', 'string'),
        C('phone', 'Телефон', 'string'),
        C('archivedAt', 'Дата архивации', 'date'),
      ];
    case 'students:groups':
      return [
        C('studentGroup', 'Группа', 'string'),
        C('total', 'Всего студентов', 'number'),
        C('residents', 'Проживающих', 'number'),
      ];
    case 'rooms:list':
      return [
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('number', 'Номер', 'string'),
        C('capacity', 'Вместимость', 'number'),
        C('roomType', 'Тип', 'string'),
        C('condition', 'Состояние', 'string'),
      ];
    case 'rooms:occupancy':
      return [
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('number', 'Номер', 'string'),
        C('capacity', 'Вместимость', 'number'),
        C('occupied', 'Занято', 'number'),
        C('free', 'Свободно', 'number'),
        C('rate', 'Заполнено, %', 'percent'),
      ];
    case 'rooms:free':
      return [
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('number', 'Номер', 'string'),
        C('free', 'Свободных мест', 'number'),
      ];
    case 'rooms:buildings':
      return [
        C('dormitory', 'Общежитие', 'string'),
        C('building', 'Корпус', 'string'),
        C('status', 'Статус', 'string'),
        C('floors', 'Этажей', 'number'),
        C('rooms', 'Комнат', 'number'),
        C('beds', 'Мест', 'number'),
        C('occupied', 'Занято', 'number'),
        C('free', 'Свободно', 'number'),
        C('rate', 'Заполнено, %', 'percent'),
      ];
    case 'accommodations:checkins':
      return [
        C('fullName', 'ФИО', 'string'),
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('room', 'Комната', 'string'),
        C('checkInDate', 'Дата заселения', 'date'),
        C('status', 'Статус', 'string'),
      ];
    case 'accommodations:checkouts':
      return [
        C('fullName', 'ФИО', 'string'),
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('room', 'Комната', 'string'),
        C('checkInDate', 'Дата заселения', 'date'),
        C('checkOutDate', 'Дата выселения', 'date'),
      ];
    case 'accommodations:relocations':
      return [
        C('fullName', 'ФИО', 'string'),
        C('fromRoom', 'Из комнаты', 'string'),
        C('toRoom', 'В комнату', 'string'),
        C('date', 'Дата', 'date'),
        C('actor', 'Выполнил', 'string'),
      ];
    case 'accommodations:studentHistory':
      return [
        C('building', 'Корпус', 'string'),
        C('floor', 'Этаж', 'number'),
        C('room', 'Комната', 'string'),
        C('checkInDate', 'С', 'date'),
        C('checkOutDate', 'По', 'date'),
        C('status', 'Статус', 'string'),
      ];
    case 'finance:charges':
      return [
        C('fullName', 'ФИО', 'string'),
        C('tariff', 'Тариф', 'string'),
        C('periodFrom', 'Период с', 'date'),
        C('periodTo', 'По', 'date'),
        C('chargeType', 'Тип', 'string'),
        C('amount', 'Начислено', 'money'),
        C('effective', 'К оплате', 'money'),
        C('allocated', 'Оплачено', 'money'),
        C('paymentStatus', 'Статус оплаты', 'string'),
      ];
    case 'finance:payments':
      return [
        C('fullName', 'ФИО', 'string'),
        C('paymentDate', 'Дата', 'date'),
        C('method', 'Способ', 'string'),
        C('status', 'Статус', 'string'),
        C('amount', 'Сумма', 'money'),
      ];
    case 'finance:debts':
      return [
        C('fullName', 'ФИО', 'string'),
        C('charged', 'Начислено', 'money'),
        C('paid', 'Оплачено', 'money'),
        C('debt', 'Долг', 'money'),
      ];
    case 'finance:studentHistory':
      return [
        C('date', 'Дата', 'date'),
        C('kind', 'Операция', 'string'),
        C('label', 'Описание', 'string'),
        C('amount', 'Сумма', 'money'),
        C('debtEffect', 'Влияние на долг', 'string'),
      ];
    case 'finance:summary':
      return [
        C('metric', 'Показатель', 'string'),
        C('amount', 'Сумма', 'money'),
        C('count', 'Количество', 'number'),
      ];
    default:
      throw new BadRequestException('Неизвестный тип отчёта.');
  }
}

/** Итоговые значения: money — Decimal (R-D-57), number — целая сумма. */
export function computeTotals(
  keys: string[],
  rows: ReportRow[],
  columns: ReportColumn[],
): Record<string, string> | null {
  if (rows.length === 0 || keys.length === 0) return null;
  const out: Record<string, string> = {};
  for (const key of keys) {
    const column = columns.find((c) => c.key === key);
    if (!column) continue;
    if (column.type === 'money') {
      let sum = new Prisma.Decimal(0);
      for (const row of rows) {
        const value = row[key];
        if (value !== null && value !== undefined && value !== '') {
          sum = sum.add(new Prisma.Decimal(String(value)));
        }
      }
      out[key] = fmtMoney(sum);
    } else {
      let sum = 0;
      for (const row of rows) {
        const value = Number(row[key]);
        if (Number.isFinite(value)) sum += value;
      }
      out[key] = String(sum);
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** Сортировка строк по колонке (money — Decimal, без floating point). */
export function sortRows(
  rows: ReportRow[],
  columns: ReportColumn[],
  sort: ParsedSort,
): void {
  const column = columns.find((c) => c.key === sort.field);
  if (!column) return;
  const key = sort.field;
  const dir = sort.direction === 'asc' ? 1 : -1;
  const isEmpty = (value: ReportRow[string]): boolean =>
    value === null || value === undefined || value === '';

  rows.sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (isEmpty(av) && isEmpty(bv)) return 0;
    if (isEmpty(av)) return 1; // пустые — в конец независимо от направления
    if (isEmpty(bv)) return -1;
    let cmp: number;
    if (column.type === 'money') {
      cmp = new Prisma.Decimal(String(av)).cmp(new Prisma.Decimal(String(bv)));
    } else if (column.type === 'number' || column.type === 'percent') {
      cmp = Number(av) - Number(bv);
    } else {
      cmp = String(av).localeCompare(String(bv), 'ru');
    }
    return dir * cmp;
  });
}

function roomIdOf(snapshot: unknown): string | null {
  if (snapshot && typeof snapshot === 'object') {
    const value = (snapshot as Record<string, unknown>).roomId;
    if (typeof value === 'string') return value;
  }
  return null;
}

function stringOf(snapshot: unknown, key: string): string | null {
  if (snapshot && typeof snapshot === 'object') {
    const value = (snapshot as Record<string, unknown>)[key];
    if (typeof value === 'string') return value;
  }
  return null;
}
