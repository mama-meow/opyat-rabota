import { jest } from '@jest/globals';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SettingsService } from '../../src/backend/modules/settings/settings.service';
import { getSettingDef, SETTINGS_DEFS } from '../../src/backend/modules/settings/settings.constants';

/**
 * Настройки (Э9, API §16.19): whitelist-ключи, строгая валидация значений,
 * readonly-режим system.maintenance, аудит SETTINGS_UPDATE, default-значения.
 */

const ACTOR = { id: 'admin-1', username: 'admin', role: 'ADMIN' as const };

function makeService(rows: Array<{ key: string; value: unknown; id?: string }> = []) {
  // Изменяемое хранилище: upsert попадает в последующие findUnique/findMany
  const store = new Map(
    rows.map((row, i) => [
      row.key,
      {
        id: row.id ?? `setting-${i}`,
        key: row.key,
        value: row.value,
        updatedAt: new Date('2026-12-19T10:00:00.000Z'),
      },
    ]),
  );

  const findMany = jest.fn().mockImplementation(() =>
    Promise.resolve(Array.from(store.values())),
  );
  const findUnique = jest
    .fn()
    .mockImplementation(({ where }: { where: { key: string } }) =>
      Promise.resolve(store.get(where.key) ?? null),
    );
  const upsert = jest.fn().mockImplementation(
    (args: {
      where: { key: string };
      create: { value: unknown };
      update: { value: unknown };
    }) => {
      const existing = store.get(args.where.key);
      store.set(args.where.key, {
        id: existing?.id ?? `setting-${store.size}`,
        key: args.where.key,
        value: args.update.value,
        updatedAt: new Date('2026-12-19T12:00:00.000Z'),
      });
      return Promise.resolve({});
    },
  );
  const auditLogInTx = jest.fn().mockResolvedValue(undefined);

  const prisma = {
    setting: { findMany, findUnique, upsert },
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma)),
  };

  const service = new SettingsService(
    prisma as never,
    { logInTx: auditLogInTx } as never,
  );
  return { service, prisma, findMany, findUnique, upsert, auditLogInTx };
}

describe('whitelist настроек', () => {
  it('содержит ключи Э9 и default-значения', () => {
    const keys = SETTINGS_DEFS.map((def) => def.key);
    expect(keys).toEqual([
      'finance.partialMonthPolicy',
      'backup.schedule',
      'system.maintenance',
    ]);
    expect(getSettingDef('finance.partialMonthPolicy')?.defaultValue).toBe('proportional');
    expect(getSettingDef('backup.schedule')?.defaultValue).toEqual({
      enabled: true,
      time: '00:00',
    });
    expect(getSettingDef('system.maintenance')?.readonly).toBe(true);
    expect(getSettingDef('nope')).toBeUndefined();
  });

  it('parse: политика и расписание строго валидны', () => {
    const policy = getSettingDef('finance.partialMonthPolicy')!;
    expect(policy.parse('full')).toBe('full');
    expect(policy.parse('FULL')).toBeNull();
    expect(policy.parse(1)).toBeNull();

    const schedule = getSettingDef('backup.schedule')!;
    expect(schedule.parse({ enabled: true, time: '03:30' })).toEqual({
      enabled: true,
      time: '03:30',
    });
    expect(schedule.parse({ enabled: true, time: '24:00' })).toBeNull();
    expect(schedule.parse({ enabled: 'yes', time: '03:30' })).toBeNull();
    expect(schedule.parse({ enabled: true })).toBeNull();
    expect(schedule.parse('03:30')).toBeNull();
    expect(schedule.parse([{ enabled: true, time: '03:30' }])).toBeNull();
  });
});

describe('GET /settings', () => {
  it('строки БД + default для отсутствующих; повреждённое → default', async () => {
    const { service } = makeService([
      { key: 'finance.partialMonthPolicy', value: 'full' },
      { key: 'backup.schedule', value: { enabled: false, time: '25:99' } },
    ]);

    const { data } = await service.list();
    expect(data).toHaveLength(3);

    const policy = data.find((item) => item.key === 'finance.partialMonthPolicy');
    expect(policy?.value).toBe('full');
    expect(policy?.updatedAt).toBe('2026-12-19T10:00:00.000Z');

    const schedule = data.find((item) => item.key === 'backup.schedule');
    expect(schedule?.value).toEqual({ enabled: true, time: '00:00' }); // повреждённое
    expect(schedule?.updatedAt).toBeNull();

    const maintenance = data.find((item) => item.key === 'system.maintenance');
    expect(maintenance?.value).toBe(false);
    expect(maintenance?.updatedAt).toBeNull();
  });

  it('GET /settings/:key: неизвестный → 404, известный — с default', async () => {
    const { service } = makeService();
    await expect(service.get('unknown.key')).rejects.toThrow(NotFoundException);
    const { data } = await service.get('backup.schedule');
    expect(data).toEqual({
      key: 'backup.schedule',
      value: { enabled: true, time: '00:00' },
      description: expect.any(String),
      updatedAt: null,
    });
  });
});

describe('PATCH /settings/:key', () => {
  it('успех: upsert + аудит атомарно, возврат обновлённого значения', async () => {
    const { service, prisma, upsert, auditLogInTx } = makeService();

    const { data } = await service.update(
      'finance.partialMonthPolicy',
      'full',
      ACTOR,
    );

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert.mock.calls[0]?.[0]).toMatchObject({
      where: { key: 'finance.partialMonthPolicy' },
      create: { value: 'full', updatedBy: 'admin-1' },
      update: { value: 'full', updatedBy: 'admin-1' },
    });
    expect(auditLogInTx).toHaveBeenCalledTimes(1);
    const entry = auditLogInTx.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(entry.action).toBe('SETTINGS_UPDATE');
    expect(entry.entityType).toBe('Setting');
    expect(entry.newValues).toEqual({
      key: 'finance.partialMonthPolicy',
      value: 'full',
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(data.value).toBe('full'); // после upsert findUnique вернёт default-мок
  });

  it('невалидное значение → 400 с русским сообщением, без записи', async () => {
    const { service, upsert } = makeService();
    await expect(
      service.update('finance.partialMonthPolicy', 'yearly', ACTOR),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.update('backup.schedule', { enabled: true, time: '9:00' }, ACTOR),
    ).rejects.toThrow(BadRequestException);
    await expect(upsert).not.toHaveBeenCalled();
  });

  it('readonly-ключ (system.maintenance) → 400, неизвестный → 404', async () => {
    const { service, upsert } = makeService();
    await expect(service.update('system.maintenance', true, ACTOR)).rejects.toThrow(
      BadRequestException,
    );
    await expect(service.update('hacking.purpose', 1, ACTOR)).rejects.toThrow(
      NotFoundException,
    );
    await expect(upsert).not.toHaveBeenCalled();
  });

  it('сообщения об ошибках — по-русски', async () => {
    const { service } = makeService();
    await expect(
      service.update('finance.partialMonthPolicy', 'x', ACTOR),
    ).rejects.toThrow('Недопустимое значение настройки');
    await expect(service.update('nope', 1, ACTOR)).rejects.toThrow('не найдена');
    await expect(service.update('system.maintenance', true, ACTOR)).rejects.toThrow(
      'только для чтения',
    );
  });
});

describe('getValue (для других модулей)', () => {
  it('нет строки → fallback; строка → parse; повреждённое → fallback', async () => {
    const parse = (value: unknown) =>
      typeof value === 'object' && value !== null && 'time' in value
        ? (value as { time: string })
        : null;

    const none = makeService();
    expect(
      await none.service.getValue('backup.schedule', parse, { time: '00:00' }),
    ).toEqual({ time: '00:00' });

    const ok = makeService([{ key: 'backup.schedule', value: { time: '04:00' } }]);
    expect(
      await ok.service.getValue('backup.schedule', parse, { time: '00:00' }),
    ).toEqual({ time: '04:00' });

    const broken = makeService([{ key: 'backup.schedule', value: 'garbage' }]);
    expect(
      await broken.service.getValue('backup.schedule', parse, { time: '00:00' }),
    ).toEqual({ time: '00:00' });
  });
});
