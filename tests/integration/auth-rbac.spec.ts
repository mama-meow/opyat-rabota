/**
 * Интеграционные тесты Э9: setup, вход, RBAC (ТЗ §4, §12, API §16.1–16.2),
 * политика паролей R-D-72. Инициализация идемпотентна: порядок файлов
 * Jest не важен.
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  ADMIN_USER,
  COMMANDANT_USER,
  api,
  closeApp,
  ensureAdmin,
  ensureCommandant,
} from './helpers/app';

describe('Э9: setup, вход и RBAC', () => {
  let adminToken = '';
  let cmdToken = '';

  beforeAll(async () => {
    adminToken = await ensureAdmin();
    cmdToken = await ensureCommandant(adminToken);
  });

  afterAll(async () => {
    await closeApp();
  });

  test('GET /setup/status → 200, needsSetup — boolean', async () => {
    const res = await api('get', '/setup/status');
    expect(res.status).toBe(200);
    expect(typeof res.body.data.needsSetup).toBe('boolean');
    // админ уже создан — повторный setup невозможен
    expect(res.body.data.needsSetup).toBe(false);
  });

  test('повторный POST /setup/first-admin → 409 CONFLICT', async () => {
    const res = await api('post', '/setup/first-admin', {
      body: { username: 'second_admin', password: 'SecondPass1', fullName: 'Второй' },
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });

  test('вход администратора → 200: accessToken, роль ADMIN, expiresIn > 0', async () => {
    const res = await api('post', '/auth/login', {
      body: { username: ADMIN_USER.username, password: ADMIN_USER.password },
    });
    expect(res.status).toBe(200);
    expect(typeof res.body.data.accessToken).toBe('string');
    expect(res.body.data.expiresIn).toBeGreaterThan(0);
    expect(res.body.data.user.role).toBe('ADMIN');
    expect(res.body.data.user.username).toBe(ADMIN_USER.username);
  });

  test('неверный пароль и неизвестный пользователь → 401 UNAUTHORIZED', async () => {
    const wrong = await api('post', '/auth/login', {
      body: { username: ADMIN_USER.username, password: 'WrongPass999' },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.body.error.code).toBe('UNAUTHORIZED');

    const unknown = await api('post', '/auth/login', {
      body: { username: 'no_such_user', password: 'Whatever123' },
    });
    expect(unknown.status).toBe(401);
    expect(unknown.body.error.code).toBe('UNAUTHORIZED');
  });

  test('GET /auth/me → 200, пользователь соответствует токену', async () => {
    const res = await api('get', '/auth/me', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.body.data.username).toBe(ADMIN_USER.username);
    expect(res.body.data.role).toBe('ADMIN');
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
  });

  test('POST /auth/logout → 200 {ok: true} (JWT stateless)', async () => {
    const res = await api('post', '/auth/logout', { token: adminToken });
    expect(res.status).toBe(200);
    expect(res.body.data.ok).toBe(true);
    // токен остаётся валидным до истечения срока (R-D-13)
    const me = await api('get', '/auth/me', { token: adminToken });
    expect(me.status).toBe(200);
  });

  test('слабые пароли при создании пользователя → 400 (R-D-72)', async () => {
    const weak: Array<[string, string]> = [
      ['weak_short', 'short'],
      ['weak_nodigit', 'allletters'],
      ['weak_nolett', '12345678'],
    ];
    for (const [username, password] of weak) {
      const res = await api('post', '/users', {
        token: adminToken,
        body: { username, password, role: 'COMMANDANT' },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('без токена → 401 на чтение и мутации', async () => {
    for (const path of ['/users', '/settings', '/backups', '/audit-logs', '/students']) {
      const res = await api('get', path);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    }
    const post = await api('post', '/students', {
      body: { lastName: 'БезТокена', firstName: 'Иван' },
    });
    expect(post.status).toBe(401);
    expect(post.body.error.code).toBe('UNAUTHORIZED');
  });

  test('C: админ-маршруты → 403 FORBIDDEN (права на Backend)', async () => {
    const denied: Array<[('get' | 'post' | 'patch'), string, unknown]> = [
      ['get', '/users', undefined],
      ['post', '/users', { username: 'cmd_denied', password: 'DeniedPass1', role: 'COMMANDANT' }],
      ['get', '/settings', undefined],
      [
        'patch',
        '/settings/finance.partialMonthPolicy',
        { value: 'full' },
      ],
      ['get', '/backups', undefined],
      ['post', '/backups', undefined],
      ['get', '/audit-logs', undefined],
    ];
    for (const [method, path, body] of denied) {
      const res = await api(method, path, { token: cmdToken, body });
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  test('C: разрешённые маршруты → 200/201 (комендант работает)', async () => {
    const students = await api('get', '/students', { token: cmdToken });
    expect(students.status).toBe(200);
    expect(Array.isArray(students.body.data)).toBe(true);

    const created = await api('post', '/students', {
      token: cmdToken,
      body: { lastName: 'Комендантов', firstName: 'Пётр' },
    });
    expect(created.status).toBe(201);
    expect(typeof created.body.data.id).toBe('string');
  });

  test('A: GET /users → 200, мета и отсутствие passwordHash', async () => {
    const res = await api('get', '/users', { token: adminToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.meta.total).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(res.body)).not.toContain('passwordHash');
    const usernames = (res.body.data as Array<{ username: string }>).map((u) => u.username);
    expect(usernames).toContain(ADMIN_USER.username);
    expect(usernames).toContain(COMMANDANT_USER.username);
  });

  test('смена пароля коменданта: цикл change-password → вход → обратно', async () => {
    const newPass = 'CmdPass5678';

    const weak = await api('post', '/auth/change-password', {
      token: cmdToken,
      body: { currentPassword: COMMANDANT_USER.password, newPassword: 'tooweak' },
    });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');

    const wrongCurrent = await api('post', '/auth/change-password', {
      token: cmdToken,
      body: { currentPassword: 'WrongPass999', newPassword: newPass },
    });
    expect(wrongCurrent.status).toBeGreaterThanOrEqual(400);
    expect(wrongCurrent.status).toBeLessThan(500);

    const changed = await api('post', '/auth/change-password', {
      token: cmdToken,
      body: { currentPassword: COMMANDANT_USER.password, newPassword: newPass },
    });
    expect(changed.status).toBe(200);

    const withNew = await api('post', '/auth/login', {
      body: { username: COMMANDANT_USER.username, password: newPass },
    });
    expect(withNew.status).toBe(200);
    // смена пароля отзывает старые токены (tokenVersion+1) — нужен свежий
    const freshToken = withNew.body.data.accessToken as string;

    // возвращаем исходный пароль, чтобы другие файлы тестов входили как раньше
    const revert = await api('post', '/auth/change-password', {
      token: freshToken,
      body: { currentPassword: newPass, newPassword: COMMANDANT_USER.password },
    });
    expect(revert.status).toBe(200);

    const withOld = await api('post', '/auth/login', {
      body: { username: COMMANDANT_USER.username, password: COMMANDANT_USER.password },
    });
    expect(withOld.status).toBe(200);
  });
});
