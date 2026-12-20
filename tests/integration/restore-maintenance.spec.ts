/**
 * Интеграционные тесты Э9: restore (R-D-71, API §16.18) и режим
 * обслуживания — prepare 202 + maintenance, блокировка мутаций 422
 * (чтение и login разрешены), complete/abort снимают maintenance,
 * аудит RESTORE_*.
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  ADMIN_USER,
  api,
  closeApp,
  createCompletedBackup,
  ensureAdmin,
  ensureCommandant,
} from './helpers/app';

describe('Э9: restore и режим обслуживания', () => {
  let adminToken = '';
  let backupId = '';
  let studentSeq = 0;

  const createStudent = async () => {
    studentSeq += 1;
    return api('post', '/students', {
      token: adminToken,
      body: { lastName: 'Обслуживание', firstName: `И${studentSeq}` },
    });
  };

  beforeAll(async () => {
    adminToken = await ensureAdmin();
    const created = await createCompletedBackup(adminToken);
    backupId = created.id;
  });

  afterAll(async () => {
    // страховка: если тест упал между prepare и complete/abort —
    // снять maintenance, чтобы не ломать остальные файлы
    if (adminToken && backupId) {
      await api('post', `/backups/${backupId}/restore/abort`, { token: adminToken });
    }
    await closeApp();
  });

  test('POST /backups/:id/restore → 202: RESTORING (подготовка, R-D-71)', async () => {
    const res = await api('post', `/backups/${backupId}/restore`, { token: adminToken });
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ backupId, status: 'RESTORING' });
  });

  test('чтение и login разрешены в режиме обслуживания', async () => {
    const settings = await api('get', '/settings', { token: adminToken });
    expect(settings.status).toBe(200);

    const students = await api('get', '/students', { token: adminToken });
    expect(students.status).toBe(200);

    const login = await api('post', '/auth/login', {
      body: { username: ADMIN_USER.username, password: ADMIN_USER.password },
    });
    expect(login.status).toBe(200);

    const audit = await api('get', '/audit-logs?filter[action]=RESTORE_PREPARE&limit=100', {
      token: adminToken,
    });
    expect(audit.status).toBe(200);
    expect(audit.body.meta.total).toBeGreaterThanOrEqual(1);
  });

  test('мутации блокируются → 422 BUSINESS_RULE_VIOLATION', async () => {
    const student = await createStudent();
    expect(student.status).toBe(422);
    expect(student.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(student.body.error.message).toContain('восстановление');

    const settings = await api('patch', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'full' },
    });
    expect(settings.status).toBe(422);

    const backup = await api('post', '/backups', { token: adminToken });
    expect(backup.status).toBe(422);

    const deleteOther = await api('delete', `/backups/${backupId}`, { token: adminToken });
    expect(deleteOther.status).toBe(422);
  });

  test('повторный prepare → 422 (восстановление уже выполняется)', async () => {
    const res = await api('post', `/backups/${backupId}/restore`, { token: adminToken });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
  });

  test('restore/complete → 200 RESTORED, maintenance снят, мутации разрешены', async () => {
    const res = await api('post', `/backups/${backupId}/restore/complete`, {
      token: adminToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ backupId, status: 'RESTORED' });

    const flag = await api('get', '/settings/system.maintenance', { token: adminToken });
    expect(flag.status).toBe(200);
    expect(flag.body.data.value).toBe(false);

    const student = await createStudent();
    expect(student.status).toBe(201);
  });

  test('повторный complete → 422 (активное восстановление не найдено)', async () => {
    const res = await api('post', `/backups/${backupId}/restore/complete`, {
      token: adminToken,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
  });

  test('отмена: prepare → мутации 422 → abort → 200, мутации разрешены', async () => {
    const prep = await api('post', `/backups/${backupId}/restore`, { token: adminToken });
    expect(prep.status).toBe(202);

    const blocked = await createStudent();
    expect(blocked.status).toBe(422);

    const abort = await api('post', `/backups/${backupId}/restore/abort`, {
      token: adminToken,
    });
    expect(abort.status).toBe(200);
    expect(abort.body.data).toEqual({ backupId, status: 'ABORTED' });

    const flag = await api('get', '/settings/system.maintenance', { token: adminToken });
    expect(flag.body.data.value).toBe(false);

    const allowed = await createStudent();
    expect(allowed.status).toBe(201);
  });

  test('prepare: неизвестный id → 404, не-UUID → 400', async () => {
    const unknown = await api(
      'post',
      '/backups/00000000-0000-4000-8000-00000000ffff/restore',
      { token: adminToken },
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');

    const invalid = await api('post', '/backups/not-a-uuid/restore', { token: adminToken });
    expect(invalid.status).toBe(400);
  });

  test('complete/abort только ADMIN: C → 403', async () => {
    const cmdToken = await ensureCommandant(adminToken);

    const res = await api('post', `/backups/${backupId}/restore/abort`, { token: cmdToken });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  test('аудит: RESTORE_PREPARE / RESTORE_COMPLETE / RESTORE_ABORT записаны', async () => {
    for (const action of ['RESTORE_PREPARE', 'RESTORE_COMPLETE', 'RESTORE_ABORT']) {
      const res = await api(
        'get',
        `/audit-logs?filter[action]=${action}&filter[entityId]=${backupId}`,
        { token: adminToken },
      );
      expect(res.status).toBe(200);
      expect(res.body.meta.total).toBeGreaterThanOrEqual(1);
    }
  });
});
