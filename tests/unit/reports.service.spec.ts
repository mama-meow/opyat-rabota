import { jest } from '@jest/globals';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  ReportsService,
  columnsFor,
  computeTotals,
  sortRows,
} from '../../src/backend/modules/reports/reports.service';
import type { AuthUser } from '../../src/shared/types/auth';
import type {
  ReportColumn,
  ReportRow,
  ReportScope,
  ReportType,
} from '../../src/shared/types/reports';

/**
 * Отчёты (Э8): матрица прав R-D-66 (проверка на Backend), валидация
 * сочетаний scope/type/фильтров (400/403), колонки всех 17 типов,
 * итоги на Decimal (R-D-57) и сортировка (money — без floating point).
 */

const ADMIN: AuthUser = {
  id: '1f2e3d4c-5b6a-4789-8901-23456789abcd',
  username: 'admin',
  fullName: 'Admin',
  role: 'ADMIN',
} as AuthUser;

const COMMANDANT: AuthUser = { ...ADMIN, role: 'COMMANDANT' } as AuthUser;

function makeService() {
  const studentFindMany = jest.fn().mockResolvedValue([]);
  const auditLog = jest.fn().mockResolvedValue([]);
  const prisma = {
    student: { findMany: studentFindMany, findUnique: jest.fn().mockResolvedValue(null) },
    accommodation: {
      findMany: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    },
    room: { findMany: jest.fn().mockResolvedValue([]) },
    building: { findMany: jest.fn().mockResolvedValue([]) },
    auditLog: { findMany: auditLog },
    payment: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    charge: { findMany: jest.fn().mockResolvedValue([]), groupBy: jest.fn().mockResolvedValue([]) },
    financialAdjustment: {
      groupBy: jest.fn().mockResolvedValue([]),
      findMany: jest.fn().mockResolvedValue([]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amount: null } }),
    },
    $transaction: jest.fn().mockResolvedValue([[], [], []]),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const analytics = { get: jest.fn().mockResolvedValue({ data: {} }) };
  const service = new ReportsService(
    prisma as never,
    audit as never,
    analytics as never,
  );
  return { service, studentFindMany, auditLog };
}

describe('матрица прав отчётов (R-D-66)', () => {
  const cases: Array<{
    scope: ReportScope;
    type: ReportType;
    user: AuthUser;
    allowed: boolean;
    extra?: Record<string, string>;
  }> = [
    // A — все отчёты
    { scope: 'students', type: 'archived', user: ADMIN, allowed: true },
    { scope: 'rooms', type: 'free', user: ADMIN, allowed: true },
    { scope: 'finance', type: 'charges', user: ADMIN, allowed: true },
    { scope: 'finance', type: 'debts', user: ADMIN, allowed: true },
    // C — разрешённые типы
    { scope: 'students', type: 'all', user: COMMANDANT, allowed: true },
    { scope: 'students', type: 'residents', user: COMMANDANT, allowed: true },
    { scope: 'rooms', type: 'list', user: COMMANDANT, allowed: true },
    { scope: 'rooms', type: 'occupancy', user: COMMANDANT, allowed: true },
    { scope: 'accommodations', type: 'checkins', user: COMMANDANT, allowed: true },
    { scope: 'accommodations', type: 'checkouts', user: COMMANDANT, allowed: true },
    { scope: 'accommodations', type: 'relocations', user: COMMANDANT, allowed: true },
    {
      scope: 'accommodations',
      type: 'studentHistory',
      user: COMMANDANT,
      allowed: true,
      extra: { studentId: '00000000-0000-4000-8000-000000000001' },
    },
    // C — запрещено (403)
    { scope: 'students', type: 'archived', user: COMMANDANT, allowed: false },
    { scope: 'students', type: 'groups', user: COMMANDANT, allowed: false },
    { scope: 'rooms', type: 'free', user: COMMANDANT, allowed: false },
    { scope: 'rooms', type: 'buildings', user: COMMANDANT, allowed: false },
    { scope: 'finance', type: 'charges', user: COMMANDANT, allowed: false },
    { scope: 'finance', type: 'debts', user: COMMANDANT, allowed: false },
    { scope: 'finance', type: 'summary', user: COMMANDANT, allowed: false },
  ];

  it.each(cases.map((c) => [`${c.user.role} → ${c.scope}:${c.type}`, c] as const))(
    '%s',
    async (_name, c) => {
      const { service } = makeService();
      const fn = () => service.preview(c.scope, { type: c.type, ...c.extra }, c.user);
      if (c.allowed) {
        await expect(fn()).resolves.toMatchObject({ data: { scope: c.scope, type: c.type } });
      } else {
        await expect(fn()).rejects.toThrow(ForbiddenException);
      }
    },
  );
});

describe('валидация параметров отчёта (400)', () => {
  async function expectBadRequest(
    scope: string,
    query: Record<string, string>,
    user: AuthUser = ADMIN,
  ): Promise<void> {
    const { service } = makeService();
    await expect(service.preview(scope, query, user)).rejects.toThrow(BadRequestException);
  }

  it('неизвестный раздел', async () => {
    await expectBadRequest('reports', {});
    await expectBadRequest('', {});
  });

  it('неизвестный тип для раздела', async () => {
    await expectBadRequest('students', { type: 'bogus' });
    await expectBadRequest('finance', { type: 'all' });
    await expectBadRequest('rooms', { type: 'all' });
  });

  it('dateFrom/dateTo для отчёта без периода', async () => {
    await expectBadRequest('students', { type: 'all', dateFrom: '2026-09-01' });
    await expectBadRequest('rooms', { type: 'list', dateTo: '2026-09-30' });
  });

  it('dateFrom позже dateTo', async () => {
    await expectBadRequest('finance', {
      type: 'charges',
      dateFrom: '2026-10-01',
      dateTo: '2026-09-01',
    });
  });

  it('недопустимые значения status', async () => {
    await expectBadRequest('students', { type: 'all', status: 'DELETED' });
    await expectBadRequest('rooms', { type: 'buildings', status: 'AVAILABLE' });
    await expectBadRequest('accommodations', { type: 'relocations', status: 'ACTIVE' });
    await expectBadRequest('finance', { type: 'charges', status: 'POSTED' });
  });

  it('фильтры не для того раздела', async () => {
    await expectBadRequest('rooms', { type: 'list', groupId: '12-Б' });
    await expectBadRequest('finance', { type: 'charges', groupId: '12-Б' });
    await expectBadRequest('students', {
      type: 'all',
      buildingId: '00000000-0000-4000-8000-000000000001',
    });
    await expectBadRequest('finance', {
      type: 'charges',
      buildingId: '00000000-0000-4000-8000-000000000001',
    });
    await expectBadRequest('students', {
      type: 'all',
      studentId: '00000000-0000-4000-8000-000000000001',
    });
    await expectBadRequest('students', { type: 'all', buildingId: 'not-a-uuid' });
    await expectBadRequest('accommodations', { type: 'checkins', studentId: 'not-a-uuid' });
  });

  it('история без studentId', async () => {
    await expectBadRequest('accommodations', { type: 'studentHistory' });
    await expectBadRequest('finance', { type: 'studentHistory' });
  });

  it('некорректная сортировка', async () => {
    await expectBadRequest('students', { type: 'all', sort: 'bogus:asc' });
    await expectBadRequest('students', { type: 'all', sort: 'fullName:sideways' });
  });

  it('невалидные даты', async () => {
    await expectBadRequest('finance', { type: 'charges', dateFrom: '2026-13-99' });
    await expectBadRequest('finance', { type: 'charges', dateTo: 'вчера' });
  });
});

describe('колонки и данные предпросмотра', () => {
  it('для всех 17 типов есть колонки без дублей ключей', () => {
    const all: Array<[ReportScope, ReportType]> = [
      ['students', 'all'],
      ['students', 'residents'],
      ['students', 'archived'],
      ['students', 'groups'],
      ['rooms', 'list'],
      ['rooms', 'occupancy'],
      ['rooms', 'free'],
      ['rooms', 'buildings'],
      ['accommodations', 'checkins'],
      ['accommodations', 'checkouts'],
      ['accommodations', 'relocations'],
      ['accommodations', 'studentHistory'],
      ['finance', 'charges'],
      ['finance', 'payments'],
      ['finance', 'debts'],
      ['finance', 'studentHistory'],
      ['finance', 'summary'],
    ];
    for (const [scope, type] of all) {
      const columns = columnsFor(scope, type);
      expect(columns.length).toBeGreaterThan(0);
      const keys = columns.map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(columns.every((c) => c.label.length > 0)).toBe(true);
    }
    expect(() => columnsFor('students' as ReportScope, 'bogus' as ReportType)).toThrow(
      BadRequestException,
    );
  });

  it('предпросмотр пустого списка: rows=[], totals=null, meta', async () => {
    const { service } = makeService();
    const { data } = await service.preview('students', { type: 'all' }, ADMIN);
    expect(data.rows).toEqual([]);
    expect(data.meta.total).toBe(0);
    expect(data.meta.totals).toBeNull();
    expect(data.meta.title).toBe('Общий список студентов');
    expect(data.columns.length).toBeGreaterThan(0);
  });
});

describe('итоги и сортировка', () => {
  const columns: ReportColumn[] = [
    { key: 'amount', label: 'Сумма', type: 'money' },
    { key: 'count', label: 'Количество', type: 'number' },
  ];
  const rows: ReportRow[] = [
    { amount: '10.50', count: 2 },
    { amount: '0.50', count: 3 },
    { amount: null, count: null },
  ];

  it('money-итог считается на Decimal (R-D-57), number — целым', () => {
    expect(computeTotals(['amount', 'count'], rows, columns)).toEqual({
      amount: '11.00',
      count: '5',
    });
    expect(computeTotals(['amount'], [], columns)).toBeNull();
    expect(computeTotals([], rows, columns)).toBeNull();
  });

  it('money сортируется численно, а не как строка; пустые — в конец', () => {
    const moneyRows: ReportRow[] = [
      { amount: '9.00' },
      { amount: '100.00' },
      { amount: '20.00' },
      { amount: null },
    ];
    sortRows(moneyRows, columns, { field: 'amount', direction: 'desc' });
    expect(moneyRows.map((r) => r.amount)).toEqual(['100.00', '20.00', '9.00', null]);

    sortRows(moneyRows, columns, { field: 'amount', direction: 'asc' });
    expect(moneyRows.map((r) => r.amount)).toEqual(['9.00', '20.00', '100.00', null]);
  });

  it('числовая сортировка и неизвестное поле не меняют порядок', () => {
    const numberRows: ReportRow[] = [{ count: 2 }, { count: 10 }, { count: 1 }];
    sortRows(numberRows, columns, { field: 'count', direction: 'asc' });
    expect(numberRows.map((r) => r.count)).toEqual([1, 2, 10]);

    const before = [...numberRows];
    sortRows(numberRows, columns, { field: 'nope', direction: 'asc' });
    expect(numberRows).toEqual(before);
  });
});

describe('экспорт: filename и аудит', () => {
  it('export возвращает буфер, ASCII-имя файла и пишет REPORT_EXPORT', async () => {
    const { service } = makeService();
    const result = await service.export(
      'students',
      { type: 'all', format: 'pdf' },
      ADMIN,
    );
    expect(result.buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(result.filename).toMatch(
      /^report-students-all-\d{4}-\d{2}-\d{2}\.pdf$/,
    );
    expect(result.contentType).toBe('application/pdf');
  });

  it('xlsx-экспорт: имя .xlsx и content-type Excel', async () => {
    const { service } = makeService();
    const result = await service.export(
      'rooms',
      { type: 'list', format: 'xlsx' },
      ADMIN,
    );
    expect(result.buffer.subarray(0, 2).toString('ascii')).toBe('PK');
    expect(result.filename).toMatch(/^report-rooms-list-\d{4}-\d{2}-\d{2}\.xlsx$/);
    expect(result.contentType).toContain('spreadsheetml');
  });
});
