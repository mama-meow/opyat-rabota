import { describe, expect, it } from '@jest/globals';
import {
  BACKUPS_POLL_INTERVAL_MS,
  backupsRefetchInterval,
} from '../../src/shared/backup-polling';
import type { BackupItem } from '../../src/shared/types/backups';

function backup(status: BackupItem['status']): BackupItem {
  return {
    id: `b-${status}`,
    type: 'MANUAL',
    status,
    sizeBytes: null,
    startedAt: '2026-12-21T10:00:00.000Z',
    finishedAt: null,
    errorMessage: null,
    creator: null,
    hasFile: false,
  };
}

/**
 * Баг SettingsPage.tsx:67 (белый экран раздела «Настройки»):
 * `query.state.data?.data.some(...)` — queryFn (services/backups.ts) возвращает
 * уже распакованный массив `BackupItem[]` (request снимает один уровень `{ data }`),
 * поэтому `.data` = undefined → "Cannot read properties of undefined (reading 'some')".
 */
describe('SettingsPage refetchInterval: воспроизведение и регрессия бага', () => {
  it('старое выражение страницы падает на реальном форме данных (массиве)', () => {
    const data = [backup('RUNNING')];
    // Именно так читал данные старый код страницы
    const legacy = data as unknown as { data: BackupItem[] };

    expect(() => legacy.data.some((item) => item.status === 'RUNNING')).toThrow(TypeError);
  });

  it('новая функция не падает на том же массиве и даёт интервал опроса', () => {
    const data = [backup('RUNNING'), backup('COMPLETED')];

    expect(backupsRefetchInterval(data)).toBe(BACKUPS_POLL_INTERVAL_MS);
  });
});

describe('backupsRefetchInterval', () => {
  it('undefined (загрузка/ошибка) → без автообновления, без исключения', () => {
    expect(backupsRefetchInterval(undefined)).toBe(false);
  });

  it('null (unwrapData без данных) → без автообновления', () => {
    expect(backupsRefetchInterval(null)).toBe(false);
  });

  it('пустой список → без автообновления', () => {
    expect(backupsRefetchInterval([])).toBe(false);
  });

  it('все копии завершены/с ошибкой → без автообновления', () => {
    expect(backupsRefetchInterval([backup('COMPLETED'), backup('FAILED')])).toBe(false);
  });

  it('есть RUNNING → опрос каждые 1.5 с', () => {
    expect(backupsRefetchInterval([backup('COMPLETED'), backup('RUNNING')])).toBe(
      BACKUPS_POLL_INTERVAL_MS,
    );
    expect(BACKUPS_POLL_INTERVAL_MS).toBe(1500);
  });

  it('не-массив (некорректный ответ) → без автообновления, без исключения', () => {
    const junk = { data: [backup('RUNNING')] } as unknown as BackupItem[];
    expect(backupsRefetchInterval(junk)).toBe(false);
  });
});
