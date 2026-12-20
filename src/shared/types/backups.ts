/** Резервные копии (API §16.18, ТЗ §14, Этап 9). */
export type BackupType = 'MANUAL' | 'AUTO';
export type BackupStatus = 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface BackupItem {
  id: string;
  type: BackupType;
  status: BackupStatus;
  /** Суммарный размер (дамп + файлы), байт; null пока не создан. */
  sizeBytes: number | null;
  startedAt: string;
  finishedAt: string | null;
  /** Безопасное сообщение: без секретов, путей и строк подключения. */
  errorMessage: string | null;
  creator: { id: string; username: string } | null;
  /** Есть ли папка копии (нужна для восстановления/удаления). */
  hasFile: boolean;
}

/** Ответ POST /backups (201, асинхронное создание — Q-BKP-03). */
export interface BackupCreateResult {
  id: string;
  status: BackupStatus;
}
