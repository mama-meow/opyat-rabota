import { jest } from '@jest/globals';
import { BadRequestException, type CallHandler, type ExecutionContext } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Observable } from 'rxjs';
import { AuditInterceptor } from '../../src/backend/common/interceptors/audit.interceptor';
import {
  AuditService,
  sanitizeAuditValue,
} from '../../src/backend/modules/audit/audit.service';
import { markAuditWritten } from '../../src/backend/modules/audit/audit-context';
import { ListAuditQueryDto } from '../../src/backend/modules/audit/dto/list-audit.query';

/**
 * Журнал действий (Э9, ТЗ §12): deny-list секретов при записи и чтении,
 * фильтры GET /audit-logs, валидация query, резервное событие
 * API_MUTATION в AuditInterceptor (страховка полноты журнала).
 */

function makeService() {
  const create = jest.fn().mockResolvedValue({});
  const count = jest.fn().mockResolvedValue(0);
  const findMany = jest.fn().mockResolvedValue([]);
  const prisma = {
    auditLog: { create, count, findMany },
    $transaction: jest.fn().mockResolvedValue([0, []]),
  };
  const service = new AuditService(prisma as never);
  return { service, create, count, findMany, prisma };
}

describe('deny-list секретов (ТЗ §12)', () => {
  it('log вычищает пароли/токены/секреты из снимков', async () => {
    const { service, create } = makeService();
    await service.log({
      userId: 'u1',
      action: 'USER_UPDATE',
      entityType: 'User',
      entityId: 'e1',
      previousValues: {
        username: 'admin',
        password: 'old-pass',
        passwordHash: '$2a$10$hash',
        nested: { token: 'jwt-value', fullName: 'Иван' },
        tokenVersion: 3,
        list: [{ secret: 's', value: 1 }],
      },
      newValues: { password: 'new-pass', roles: ['ADMIN'] },
      description: 'Изменение пользователя',
    });

    expect(create).toHaveBeenCalledTimes(1);
    const data = create.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    const prev = data.data.previousValues as Record<string, unknown>;
    expect(prev.username).toBe('admin');
    expect(prev.password).toBeUndefined();
    expect(prev.passwordHash).toBeUndefined();
    expect(prev.tokenVersion).toBeUndefined(); // содержит "token"
    expect((prev.nested as Record<string, unknown>).token).toBeUndefined();
    expect((prev.nested as Record<string, unknown>).fullName).toBe('Иван');
    expect((prev.list as Array<Record<string, unknown>>)[0]).toEqual({ value: 1 });
    expect(data.data.newValues).toEqual({ roles: ['ADMIN'] });
    expect(data.data.description).toBe('Изменение пользователя');
  });

  it('sanitizeAuditValue: Date → ISO, не-JSON отбрасывается, глубина ограничена', () => {
    expect(sanitizeAuditValue({ at: new Date('2026-12-19T10:00:00.000Z') })).toEqual({
      at: '2026-12-19T10:00:00.000Z',
    });
    expect(sanitizeAuditValue({ fn: () => 1, undef: undefined, ok: 1 })).toEqual({ ok: 1 });
    expect(sanitizeAuditValue(null)).toBeNull();

    let deep: Record<string, unknown> = { leaf: true };
    for (let i = 0; i < 10; i += 1) deep = { child: deep };
    const result = sanitizeAuditValue(deep) as Record<string, unknown>;
    // глубже MAX_DEPTH (6) — ветка обрезается, но объект не падает
    expect(result).toBeDefined();
  });

  it('чтение журнала тоже вычищает секреты из старых строк', async () => {
    const { service, prisma } = makeService();
    prisma.$transaction.mockResolvedValue([
      1,
      [
        {
          id: 'log1',
          userId: 'u1',
          action: 'USER_CREATE',
          entityType: 'User',
          entityId: null,
          timestamp: new Date('2026-12-19T10:00:00.000Z'),
          previousValues: null,
          newValues: { username: 'admin', passwordHash: '$2a$10$leak' },
          description: null,
          user: { id: 'u1', username: 'admin' },
        },
      ],
    ]);

    const { data, meta } = await service.list({});
    expect(data).toHaveLength(1);
    expect(data[0]?.newValues).toEqual({ username: 'admin' });
    expect(data[0]?.user).toEqual({ id: 'u1', username: 'admin' });
    expect(data[0]?.timestamp).toBe('2026-12-19T10:00:00.000Z');
    expect(meta).toEqual({ page: 1, limit: 20, total: 1, totalPages: 1 });
  });
});

describe('GET /audit-logs: фильтры и валидация', () => {
  it('фильтры в обеих формах попадают в where; пагинация считается', async () => {
    const { service, prisma } = makeService();
    prisma.$transaction.mockResolvedValue([0, []]);

    await service.list({
      'filter[action]': 'STUDENT_CREATE',
      filter: { entityType: 'Student' },
      page: 2,
      limit: 50,
    });

    const countWhere = (
      prisma.auditLog.count.mock.calls[0]?.[0] as { where: Record<string, unknown> }
    ).where;
    expect(countWhere.action).toBe('STUDENT_CREATE');
    expect(countWhere.entityType).toBe('Student');

    const findArgs = prisma.auditLog.findMany.mock.calls[0]?.[0] as {
      skip: number;
      take: number;
      orderBy: unknown[];
    };
    expect(findArgs.skip).toBe(50);
    expect(findArgs.take).toBe(50);
    expect(findArgs.orderBy).toEqual([{ timestamp: 'desc' }, { id: 'desc' }]);
  });

  it('невалидные entityId/userId/даты → 400', async () => {
    const { service } = makeService();
    await expect(service.list({ 'filter[entityId]': 'not-a-uuid' })).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.list({ filter: { userId: 'x' } })).rejects.toThrow(BadRequestException);
    await expect(service.list({ dateFrom: 'вчера' })).rejects.toThrow(BadRequestException);
    await expect(service.list({ dateTo: '2026-02-30' })).rejects.toThrow(BadRequestException);
    await expect(
      service.list({ dateFrom: '2026-12-10', dateTo: '2026-12-01' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('диапазон дат → timestamp gte/lte', async () => {
    const { service, prisma } = makeService();
    prisma.$transaction.mockResolvedValue([0, []]);
    await service.list({ dateFrom: '2026-12-01', dateTo: '2026-12-18' });
    const where = (
      prisma.auditLog.count.mock.calls[0]?.[0] as { where: { timestamp: Record<string, Date> } }
    ).where;
    expect(where.timestamp.gte?.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(where.timestamp.lte?.toISOString()).toBe('2026-12-18T23:59:59.999Z');
  });
});

describe('DTO GET /audit-logs', () => {
  it('page/limit трансформируются в числа; даты валидны', async () => {
    const dto = plainToInstance(ListAuditQueryDto, { page: '3', limit: '10' });
    expect(dto.page).toBe(3);
    expect(dto.limit).toBe(10);
    expect(await validate(dto)).toHaveLength(0);

    expect(await validate(plainToInstance(ListAuditQueryDto, { dateFrom: '2026-12-19' }))).toHaveLength(0);
    expect(
      (await validate(plainToInstance(ListAuditQueryDto, { dateFrom: '2026-13-01' }))).length,
    ).toBeGreaterThan(0);
    expect(
      (await validate(plainToInstance(ListAuditQueryDto, { dateFrom: '2026-02-30' }))).length,
    ).toBeGreaterThan(0);
    expect(
      (await validate(plainToInstance(ListAuditQueryDto, { limit: '500' }))).length,
    ).toBeGreaterThan(0);
  });
});

describe('AuditInterceptor (страховка покрытия)', () => {
  function makeContext(method: string): ExecutionContext {
    const req = { method, path: '/api/v1/rooms', user: { id: 'user-1' } };
    return {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => req,
        getResponse: () => ({}),
        getNext: () => undefined,
      }),
    } as unknown as ExecutionContext;
  }

  function makeInterceptor() {
    const { service } = makeService();
    const logSpy = jest.spyOn(service, 'log').mockResolvedValue(undefined);
    const interceptor = new AuditInterceptor(service);
    return { interceptor, logSpy };
  }

  function handler(handle: () => Observable<unknown>): CallHandler {
    return { handle } as CallHandler;
  }

  it('мутация без ручного аудита → резервное API_MUTATION', () => {
    const { interceptor, logSpy } = makeInterceptor();
    interceptor
      .intercept(makeContext('POST'), handler(() => new Observable((sub) => {
        sub.next({ data: {} });
        sub.complete();
      })))
      .subscribe();

    expect(logSpy).toHaveBeenCalledTimes(1);
    const entry = logSpy.mock.calls[0]?.[0];
    expect(entry?.action).toBe('API_MUTATION');
    expect(entry?.userId).toBe('user-1');
    expect(entry?.description).toContain('POST /api/v1/rooms');
  });

  it('ручной аудит внутри обработчика подавляет резервное событие', () => {
    const { interceptor, logSpy } = makeInterceptor();
    interceptor
      .intercept(
        makeContext('POST'),
        handler(
          () =>
            new Observable((sub) => {
              markAuditWritten(); // имитация audit.log в сервисе
              sub.next({});
              sub.complete();
            }),
        ),
      )
      .subscribe();

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('ошибка обработчика и GET не порождают резервное событие', () => {
    const { interceptor, logSpy } = makeInterceptor();

    interceptor
      .intercept(
        makeContext('POST'),
        handler(() => new Observable((sub) => sub.error(new Error('boom')))),
      )
      .subscribe({ error: () => undefined });
    expect(logSpy).not.toHaveBeenCalled();

    interceptor
      .intercept(makeContext('GET'), handler(() => new Observable((sub) => {
        sub.next({});
        sub.complete();
      })))
      .subscribe();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it('асинхронный обработчик: событие фиксируется по завершении запроса', async () => {
    const { interceptor, logSpy } = makeInterceptor();
    let completed = false;
    interceptor
      .intercept(
        makeContext('PATCH'),
        handler(
          () =>
            new Observable((sub) => {
              void Promise.resolve().then(() => {
                sub.next({});
                sub.complete();
              });
            }),
        ),
      )
      .subscribe({
        complete: () => {
          completed = true;
        },
      });

    await new Promise((resolve) => setImmediate(resolve));
    expect(completed).toBe(true);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0]?.[0]?.action).toBe('API_MUTATION');
  });
});
