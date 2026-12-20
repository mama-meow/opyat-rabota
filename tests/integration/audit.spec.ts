/**
 * Интеграционные тесты Э9: журнал действий (ТЗ §12, API §16.17) —
 * покрытие мутаций, фильтры, неизменяемость через API, deny-list
 * секретов и отсутствие резервных API_MUTATION (КП-6).
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  ADMIN_USER,
  COMMANDANT_USER,
  api,
  closeApp,
  ensureAdmin,
  ensureCommandant,
  getPrisma,
} from './helpers/app';

describe('Э9: журнал действий (audit-logs)', () => {
  let adminToken = '';

  beforeAll(async () => {
    adminToken = await ensureAdmin();
    // мутации, покрытие которых проверяется ниже
    const settings = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'proportional' },
    });
    expect(settings.status).toBe(200);

    const student = await api('post', '/students', {
      token: adminToken,
      body: { lastName: 'Журнальный', firstName: 'Игорь' },
    });
    expect(student.status).toBe(201);
  });

  afterAll(async () => {
    await closeApp();
  });

  test('GET /audit-logs → 200: data + meta, события §12 присутствуют', async () => {
    const res = await api('get', '/audit-logs?limit=100', { token: adminToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.meta.total).toBeGreaterThan(0);

    const actions = new Set(
      (res.body.data as Array<{ action: string }>).map((row) => row.action),
    );
    // события из разных модулей (§12: пользователи, финансы, система)
    expect(actions.has('SETUP_FIRST_ADMIN')).toBe(true);
    expect(actions.has('AUTH_LOGIN')).toBe(true);
    expect(actions.has('SETTINGS_UPDATE')).toBe(true);
    expect(actions.has('STUDENT_CREATE')).toBe(true);
  });

  test('фильтр filter[action] → только выбранное действие', async () => {
    const res = await api('get', '/audit-logs?filter[action]=SETTINGS_UPDATE&limit=100', {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBeGreaterThanOrEqual(1);
    for (const row of res.body.data as Array<{ action: string }>) {
      expect(row.action).toBe('SETTINGS_UPDATE');
    }
  });

  test('точечная форма filter.action не документирована → 400 (whitelist query)', async () => {
    // API §16.17 документирует только форму filter[action]; неизвестные
    // параметры query отклоняются глобальным ValidationPipe
    const res = await api('get', '/audit-logs?filter.action=STUDENT_CREATE', {
      token: adminToken,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('фильтр filter[entityType] → только выбранные сущности', async () => {
    const res = await api('get', '/audit-logs?filter[entityType]=Setting&limit=100', {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    for (const row of res.body.data as Array<{ entityType: string }>) {
      expect(row.entityType).toBe('Setting');
    }
  });

  test('валидация query: даты, page/limit, UUID → 400 VALIDATION_ERROR', async () => {
    const cases = [
      '/audit-logs?dateFrom=2026-13-99',
      '/audit-logs?dateTo=вчера',
      '/audit-logs?page=0',
      '/audit-logs?limit=0',
      '/audit-logs?limit=1000',
      '/audit-logs?filter[entityId]=not-a-uuid',
      '/audit-logs?filter[userId]=not-a-uuid',
    ];
    for (const path of cases) {
      const res = await api('get', path, { token: adminToken });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('пагинация: limit=1 → одна запись, meta корректен', async () => {
    const res = await api('get', '/audit-logs?limit=1&page=1', { token: adminToken });
    expect(res.status).toBe(200);
    expect((res.body.data as unknown[]).length).toBe(1);
    expect(res.body.meta.limit).toBe(1);
    expect(res.body.meta.total).toBeGreaterThanOrEqual(1);
    expect(res.body.meta.totalPages).toBeGreaterThanOrEqual(1);
  });

  test('журнал только на чтение: изменение/удаление через API невозможны', async () => {
    const id = '00000000-0000-4000-8000-00000000fffe';
    const attempts: Array<['post' | 'patch' | 'delete', string]> = [
      ['post', '/audit-logs'],
      ['patch', `/audit-logs/${id}`],
      ['delete', `/audit-logs/${id}`],
    ];
    for (const [method, path] of attempts) {
      const res = await api(method, path, { token: adminToken, body: {} });
      // маршрутов не существует — Настраиваемый роутер отдаёт 404
      expect(res.status).toBe(404);
    }
  });

  test('права: C → 403, без токена → 401', async () => {
    const prisma = await getPrisma();
    const cmd = await prisma.user.findUnique({
      where: { username: COMMANDANT_USER.username },
      select: { id: true },
    });
    expect(cmd).not.toBeNull();

    const cmdToken = await ensureCommandant(adminToken);

    const forbidden = await api('get', '/audit-logs', { token: cmdToken });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');

    const anonymous = await api('get', '/audit-logs');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.error.code).toBe('UNAUTHORIZED');
  });

  test('резервных API_MUTATION нет — все мутации §12 покрыты вручную (КП-6)', async () => {
    const prisma = await getPrisma();
    const count = await prisma.auditLog.count({ where: { action: 'API_MUTATION' } });
    expect(count).toBe(0);
  });

  test('deny-list: пароли и хэши не попадают в журнал (ТЗ §12)', async () => {
    const prisma = await getPrisma();
    const rows = await prisma.auditLog.findMany({
      select: { action: true, newValues: true, previousValues: true, description: true },
    });
    expect(rows.length).toBeGreaterThan(0);
    const dump = JSON.stringify(rows);

    expect(dump).not.toContain(ADMIN_USER.password);
    expect(dump).not.toContain(COMMANDANT_USER.password);
    expect(dump).not.toContain('passwordHash');
    expect(dump).not.toContain('newPassword');
    expect(dump).not.toContain('currentPassword');
  });

  test('события привязаны к пользователю-исполнителю', async () => {
    const prisma = await getPrisma();
    const admin = await prisma.user.findUnique({
      where: { username: ADMIN_USER.username },
      select: { id: true },
    });
    expect(admin).not.toBeNull();

    const res = await api('get', `/audit-logs?filter[userId]=${admin!.id}&limit=100`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBeGreaterThanOrEqual(1);
    for (const row of res.body.data as Array<{ user: { id: string } | null }>) {
      expect(row.user?.id).toBe(admin!.id);
    }
  });
});
