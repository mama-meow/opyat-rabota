/**
 * Интеграционные тесты Э9: резервное копирование (ТЗ §14, API §16.18) —
 * асинхронное создание 201→RUNNING→COMPLETED (R-D-71), список/получение,
 * удаление только ADMIN (R-D-70), аудит BACKUP_CREATE/BACKUP_DELETE.
 */
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import {
  api,
  closeApp,
  ensureAdmin,
  ensureCommandant,
  waitForBackupSettled,
} from './helpers/app';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('Э9: резервное копирование (backups)', () => {
  let adminToken = '';
  let cmdToken = '';
  let backupId = '';

  beforeAll(async () => {
    adminToken = await ensureAdmin();
    cmdToken = await ensureCommandant(adminToken);
  });

  afterAll(async () => {
    await closeApp();
  });

  test('POST /backups → 201: {id, status: RUNNING} — создание в фоне (Q-BKP-03)', async () => {
    const res = await api('post', '/backups', { token: adminToken });
    expect(res.status).toBe(201);
    expect(UUID_RE.test(res.body.data.id)).toBe(true);
    expect(res.body.data.status).toBe('RUNNING');
    backupId = res.body.data.id;
  });

  test('GET /backups/:id: polling до COMPLETED, метаданные корректны (R-D-71)', async () => {
    const status = await waitForBackupSettled(adminToken, backupId);
    expect(status).toBe('COMPLETED');

    const res = await api('get', `/backups/${backupId}`, { token: adminToken });
    expect(res.status).toBe(200);
    const item = res.body.data;
    expect(item.type).toBe('MANUAL');
    expect(item.status).toBe('COMPLETED');
    expect(item.sizeBytes).toBeGreaterThan(0);
    expect(item.hasFile).toBe(true);
    expect(item.errorMessage).toBeNull();
    expect(item.finishedAt).not.toBeNull();
    expect(item.creator?.username).toBe('it_admin');
  });

  test('GET /backups → 200: список содержит копию', async () => {
    const res = await api('get', '/backups', { token: adminToken });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    const found = (res.body.data as Array<{ id: string }>).find((b) => b.id === backupId);
    expect(found).toBeDefined();
  });

  test('аудит: BACKUP_CREATE — ровно 2 события (RUNNING + COMPLETED)', async () => {
    const res = await api(
      'get',
      `/audit-logs?filter[action]=BACKUP_CREATE&filter[entityId]=${backupId}&limit=100`,
      { token: adminToken },
    );
    expect(res.status).toBe(200);
    expect(res.body.meta.total).toBe(2);
    const statuses = (res.body.data as Array<{ newValues: { status?: string } }>)
      .map((row) => row.newValues.status)
      .sort();
    expect(statuses).toEqual(['COMPLETED', 'RUNNING']);
  });

  test('права: C → 403, без токена → 401 (чтение и создание)', async () => {
    const readC = await api('get', '/backups', { token: cmdToken });
    expect(readC.status).toBe(403);
    expect(readC.body.error.code).toBe('FORBIDDEN');

    const writeC = await api('post', '/backups', { token: cmdToken });
    expect(writeC.status).toBe(403);
    expect(writeC.body.error.code).toBe('FORBIDDEN');

    const anonymous = await api('get', '/backups');
    expect(anonymous.status).toBe(401);

    const anonWrite = await api('post', '/backups');
    expect(anonWrite.status).toBe(401);
  });

  test('валидация id: не-UUID → 400, неизвестный → 404', async () => {
    const invalid = await api('get', '/backups/not-a-uuid', { token: adminToken });
    expect(invalid.status).toBe(400);

    const unknown = await api('get', '/backups/00000000-0000-4000-8000-00000000ffff', {
      token: adminToken,
    });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
  });

  test('DELETE /backups/:id → 200; повторный → 404; аудит BACKUP_DELETE', async () => {
    const del = await api('delete', `/backups/${backupId}`, { token: adminToken });
    expect(del.status).toBe(200);
    expect(del.body.data.id).toBe(backupId);

    const gone = await api('get', `/backups/${backupId}`, { token: adminToken });
    expect(gone.status).toBe(404);

    const again = await api('delete', `/backups/${backupId}`, { token: adminToken });
    expect(again.status).toBe(404);

    const audit = await api(
      'get',
      `/audit-logs?filter[action]=BACKUP_DELETE&filter[entityId]=${backupId}`,
      { token: adminToken },
    );
    expect(audit.status).toBe(200);
    expect(audit.body.meta.total).toBe(1);

    const deleteC = await api('delete', `/backups/${backupId}`, { token: cmdToken });
    expect(deleteC.status).toBe(403);
    expect(deleteC.body.error.code).toBe('FORBIDDEN');
  });
});
