/**
 * Интеграционные тесты Э9: настройки (ТЗ §14, API §16.19) — whitelist
 * ключей, строгая валидация на Backend, readonly-ключ system.maintenance,
 * права ADMIN, аудит SETTINGS_UPDATE.
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  api,
  closeApp,
  ensureAdmin,
  ensureCommandant,
} from './helpers/app';

describe('Э9: настройки (settings)', () => {
  let adminToken = '';
  let cmdToken = '';

  beforeAll(async () => {
    adminToken = await ensureAdmin();
    cmdToken = await ensureCommandant(adminToken);
  });

  afterAll(async () => {
    // вернуть значения по умолчанию, чтобы другие файлы не зависели от теста
    await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'proportional' },
    }).catch(() => undefined);
    await closeApp();
  });

  test('GET /settings → 200: только whitelist-ключи', async () => {
    const res = await api('get', '/settings', { token: adminToken });
    expect(res.status).toBe(200);
    const keys = (res.body.data as Array<{ key: string }>).map((s) => s.key).sort();
    expect(keys).toEqual(['backup.schedule', 'finance.partialMonthPolicy', 'system.maintenance']);
    for (const item of res.body.data as Array<{ value: unknown; description: string }>) {
      expect(item.value).not.toBeNull();
      expect(typeof item.description).toBe('string');
    }
  });

  test('GET /settings/:key → 200; неизвестный ключ → 404', async () => {
    const one = await api('get', '/settings/finance.partialMonthPolicy', { token: adminToken });
    expect(one.status).toBe(200);
    expect(['proportional', 'full']).toContain(one.body.data.value);

    const unknown = await api('get', '/settings/no.such.key', { token: adminToken });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });

  test('PATCH валидного значения → 200, значение применилось', async () => {
    const res = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'full' },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.value).toBe('full');

    const check = await api('get', '/settings/finance.partialMonthPolicy', { token: adminToken });
    expect(check.body.data.value).toBe('full');
  });

  test('PATCH невалидного значения → 400 VALIDATION_ERROR', async () => {
    const cases: unknown[] = [
      'bogus',
      42,
      null,
      { value: 'partial' },
    ];
    for (const value of cases) {
      const res = await api('patch', '/settings/finance.partialMonthPolicy', {
        token: adminToken,
        body: { value },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('PATCH backup.schedule: неверное время/формат → 400 (R-D-69)', async () => {
    const cases: unknown[] = [
      { enabled: true, time: '25:00' },
      { enabled: true, time: '0:00' },
      { enabled: 'yes', time: '00:00' },
      { enabled: true },
      'daily',
      [true, '00:00'],
    ];
    for (const value of cases) {
      const res = await api('patch', '/settings/backup.schedule', {
        token: adminToken,
        body: { value },
      });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
  });

  test('PATCH backup.schedule корректное → 200; расписание остаётся выключенным', async () => {
    const res = await api('patch', '/settings/backup.schedule', {
      token: adminToken,
      body: { value: { enabled: false, time: '03:30' } },
    });
    expect(res.status).toBe(200);
    expect(res.body.data.value).toEqual({ enabled: false, time: '03:30' });

    // возвращаем тестовое значение (enabled=false — не запускает AUTO-копии)
    const back = await api('patch', '/settings/backup.schedule', {
      token: adminToken,
      body: { value: { enabled: false, time: '00:00' } },
    });
    expect(back.status).toBe(200);
  });

  test('system.maintenance — readonly: PATCH → 400, GET работает', async () => {
    const res = await api('patch', '/settings/system.maintenance', {
      token: adminToken,
      body: { value: true },
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.message).toContain('только для чтения');

    const check = await api('get', '/settings/system.maintenance', { token: adminToken });
    expect(check.status).toBe(200);
    expect(typeof check.body.data.value).toBe('boolean');
    // тест не должен был включить maintenance
    expect(check.body.data.value).toBe(false);
  });

  test('неизвестный ключ → 404; лишнее поле в теле → 400', async () => {
    const unknown = await api('patch', '/settings/no.such.key', {
      token: adminToken,
      body: { value: 1 },
    });
    expect(unknown.status).toBe(404);

    const extra = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'full', description: 'нельзя' },
    });
    expect(extra.status).toBe(400);
    expect(extra.body.error.code).toBe('VALIDATION_ERROR');

    const missing = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: {},
    });
    expect(missing.status).toBe(400);
  });

  test('права: C → 403, без токена → 401', async () => {
    const read = await api('get', '/settings', { token: cmdToken });
    expect(read.status).toBe(403);
    expect(read.body.error.code).toBe('FORBIDDEN');

    const write = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: cmdToken,
      body: { value: 'full' },
    });
    expect(write.status).toBe(403);

    const anonymous = await api('get', '/settings');
    expect(anonymous.status).toBe(401);
  });

  test('каждое изменение пишется в журнал SETTINGS_UPDATE', async () => {
    const before = await api('get', '/audit-logs?filter[action]=SETTINGS_UPDATE&limit=100', {
      token: adminToken,
    });
    expect(before.status).toBe(200);
    const totalBefore = before.body.meta.total as number;

    const res = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'proportional' },
    });
    expect(res.status).toBe(200);

    const after = await api('get', '/audit-logs?filter[action]=SETTINGS_UPDATE&limit=100', {
      token: adminToken,
    });
    expect(after.body.meta.total).toBe(totalBefore + 1);

    const latest = (after.body.data as Array<{ newValues: { key?: string } }>)[0];
    expect(latest.newValues.key).toBe('finance.partialMonthPolicy');
  });
});
