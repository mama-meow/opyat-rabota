import type { BackupItem } from './types/backups';

/** Опрос RUNNING-копии (Q-BKP-03): 1.5 с. */
export const BACKUPS_POLL_INTERVAL_MS = 1500;

/**
 * Интервал refetchInterval для списка резервных копий: пока есть RUNNING —
 * опрос каждые 1.5 с, иначе автообновление выключено.
 *
 * Данные queryFn — уже распакованный массив (services/backups.ts), а в
 * момент загрузки/ошибки их ещё нет: поэтому принимаем и `undefined`/`null`,
 * и не-массив (защита от падения белым экраном, баг SettingsPage:67).
 */
export function backupsRefetchInterval(
  data: readonly BackupItem[] | null | undefined,
): number | false {
  if (!Array.isArray(data)) return false;
  return data.some((item) => item.status === 'RUNNING') ? BACKUPS_POLL_INTERVAL_MS : false;
}
