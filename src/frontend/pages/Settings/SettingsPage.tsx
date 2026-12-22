import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArchiveRestore,
  HardDrive,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchSettings, updateSetting } from '@/services/settings';
import {
  abortRestore,
  completeRestore,
  createBackup,
  deleteBackup,
  fetchBackups,
  prepareRestore,
} from '@/services/backups';
import type { BackupItem } from '@shared/types/backups';
import { backupsRefetchInterval } from '@shared/backup-polling';
import { ConfirmDialog } from '../Students/ConfirmDialog';

const POLICY_LABELS: Record<string, string> = {
  proportional: 'Пропорционально (доля дней месяца)',
  full: 'Полная сумма месяца',
};

const STATUS_LABELS: Record<BackupItem['status'], string> = {
  RUNNING: 'Создаётся…',
  COMPLETED: 'Готова',
  FAILED: 'Ошибка',
};

/**
 * Настройки (ТЗ §14/§15, API §16.18/§16.19, этап Э9): параметры системы,
 * резервное копирование (создание/polling/удаление) и restore через
 * Electron IPC. Доступ только ADMIN (проверяет Backend).
 */
export function SettingsPage() {
  const queryClient = useQueryClient();

  const [policy, setPolicy] = useState('');
  const [scheduleEnabled, setScheduleEnabled] = useState(true);
  const [scheduleTime, setScheduleTime] = useState('00:00');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [creating, setCreating] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [confirm, setConfirm] = useState<
    { kind: 'delete' | 'restore'; backup: BackupItem } | null
  >(null);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
  });

  const backupsQuery = useQuery({
    queryKey: ['backups'],
    queryFn: fetchBackups,
    // polling RUNNING-копии (Q-BKP-03): 1.5 с, иначе без автообновления.
    // Данные здесь — массив (request уже распаковал `{ data }`), а не `{ data }`.
    refetchInterval: (query) => backupsRefetchInterval(query.state.data),
  });

  // `?? []` покрывает и undefined (загрузка/ошибка), и null из unwrapData
  const settings = settingsQuery.data ?? [];
  const maintenance =
    settings.find((item) => item.key === 'system.maintenance')?.value === true;
  const policyRow = settings.find((item) => item.key === 'finance.partialMonthPolicy');
  const scheduleRow = settings.find((item) => item.key === 'backup.schedule');

  // Синхронизация локального состояния с загруженными настройками
  useEffect(() => {
    if (policyRow) setPolicy(String(policyRow.value));
  }, [policyRow]);
  useEffect(() => {
    if (scheduleRow && typeof scheduleRow.value === 'object' && scheduleRow.value !== null) {
      const value = scheduleRow.value as { enabled?: unknown; time?: unknown };
      if (typeof value.enabled === 'boolean') setScheduleEnabled(value.enabled);
      if (typeof value.time === 'string') setScheduleTime(value.time);
    }
  }, [scheduleRow]);

  const backups = backupsQuery.data ?? [];
  const anyRunning = backups.some((item) => item.status === 'RUNNING');
  const busy = restoreBusy || maintenance;

  function errorText(error: unknown, fallback: string): string {
    return error instanceof ApiError ? error.message : fallback;
  }

  async function savePolicy(): Promise<void> {
    setSavingPolicy(true);
    setNotice(null);
    try {
      await updateSetting('finance.partialMonthPolicy', policy);
      setNotice({ kind: 'success', text: 'Политика начислений сохранена.' });
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    } catch (error) {
      setNotice({ kind: 'error', text: errorText(error, 'Не удалось сохранить настройку.') });
    } finally {
      setSavingPolicy(false);
    }
  }

  async function saveSchedule(): Promise<void> {
    setSavingSchedule(true);
    setNotice(null);
    try {
      await updateSetting('backup.schedule', {
        enabled: scheduleEnabled,
        time: scheduleTime,
      });
      setNotice({ kind: 'success', text: 'Расписание резервного копирования сохранено.' });
      await queryClient.invalidateQueries({ queryKey: ['settings'] });
    } catch (error) {
      setNotice({ kind: 'error', text: errorText(error, 'Не удалось сохранить расписание.') });
    } finally {
      setSavingSchedule(false);
    }
  }

  async function onCreateBackup(): Promise<void> {
    setCreating(true);
    setNotice(null);
    try {
      await createBackup();
      setNotice({ kind: 'success', text: 'Создание резервной копии запущено.' });
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      setNotice({ kind: 'error', text: errorText(error, 'Не удалось запустить создание копии.') });
    } finally {
      setCreating(false);
    }
  }

  async function onDeleteBackup(backup: BackupItem): Promise<void> {
    setConfirm(null);
    setNotice(null);
    try {
      await deleteBackup(backup.id);
      setNotice({ kind: 'success', text: 'Резервная копия удалена.' });
      await queryClient.invalidateQueries({ queryKey: ['backups'] });
    } catch (error) {
      setNotice({ kind: 'error', text: errorText(error, 'Не удалось удалить копию.') });
    }
  }

  /**
   * Restore (R-D-71): prepare (maintenance + план) → Electron IPC
   * (стоп Backend → pg_restore → storage → старт) → complete/abort.
   */
  async function onRestoreBackup(backup: BackupItem): Promise<void> {
    setConfirm(null);
    setNotice(null);
    setRestoreBusy(true);
    try {
      await prepareRestore(backup.id);
    } catch (error) {
      setNotice({ kind: 'error', text: errorText(error, 'Не удалось подготовить восстановление.') });
      setRestoreBusy(false);
      return;
    }

    try {
      const api = window.dormitoryApi;
      if (!api?.backups) {
        await abortRestore(backup.id).catch(() => undefined);
        setNotice({
          kind: 'error',
          text: 'Восстановление доступно только в настольном приложении.',
        });
        return;
      }

      const result = await api.backups.restore(backup.id);
      if (result.ok) {
        await completeRestore(backup.id);
        setNotice({
          kind: 'success',
          text: 'Восстановление завершено: база данных и файлы заменены данными копии.',
        });
      } else {
        await abortRestore(backup.id).catch(() => undefined);
        setNotice({
          kind: 'error',
          text: result.error?.message ?? 'Восстановление не удалось.',
        });
      }
    } catch (error) {
      await abortRestore(backup.id).catch(() => undefined);
      setNotice({ kind: 'error', text: errorText(error, 'Восстановление не удалось.') });
    } finally {
      setRestoreBusy(false);
      await queryClient.invalidateQueries();
    }
  }

  const policyDirty = policy !== '' && policy !== String(policyRow?.value ?? '');

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Настройки</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Параметры системы и резервное копирование (ТЗ §14, только администратор)
        </p>
      </div>

      {restoreBusy && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
          Выполняется восстановление: Backend будет остановлен и перезапущен. Не закрывайте
          приложение…
        </div>
      )}
      {maintenance && !restoreBusy && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Система в режиме обслуживания: выполняется восстановление из резервной копии.
        </div>
      )}
      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
            notice.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {notice.kind === 'error' ? (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          ) : (
            <Save className="h-4 w-4 shrink-0" />
          )}
          {notice.text}
        </div>
      )}

      {/* Ошибки/загрузка настроек: показываем отдельно от списка копий,
          чтобы сбой одного запроса не прятал данные другого */}
      {settingsQuery.isError && (
        <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
          Не удалось загрузить настройки: {errorText(settingsQuery.error, 'сервер недоступен.')}
        </div>
      )}
      {settingsQuery.isLoading && !settingsQuery.isError && (
        <div className="text-sm text-slate-500">Загрузка настроек…</div>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Политика начислений</h2>
          <p className="mt-1 text-sm text-slate-500">
            Обработка неполного месяца при автоначислениях (R-D-62).
          </p>
          <div className="mt-3 flex items-end gap-3">
            <label className="flex-1">
              <span className="text-xs font-medium text-slate-600">Политика</span>
              <select
                value={policy}
                onChange={(e) => setPolicy(e.target.value)}
                disabled={busy}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 disabled:bg-slate-50"
              >
                <option value="proportional">{POLICY_LABELS.proportional}</option>
                <option value="full">{POLICY_LABELS.full}</option>
              </select>
            </label>
            <Button
              onClick={() => void savePolicy()}
              disabled={savingPolicy || busy || !policyDirty || policy === ''}
            >
              <Save className="h-4 w-4" />
              {savingPolicy ? 'Сохранение…' : 'Сохранить'}
            </Button>
          </div>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Расписание бэкапов</h2>
          <p className="mt-1 text-sm text-slate-500">
            Автоматическое копирование ежедневно, пока приложение запущено (R-D-69).
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-2 pb-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={scheduleEnabled}
                onChange={(e) => setScheduleEnabled(e.target.checked)}
                disabled={busy}
                className="h-4 w-4 rounded border-slate-300"
              />
              Включено
            </label>
            <label>
              <span className="text-xs font-medium text-slate-600">Время</span>
              <input
                type="time"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                disabled={busy || !scheduleEnabled}
                className="mt-1 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 disabled:bg-slate-50"
              />
            </label>
            <Button
              onClick={() => void saveSchedule()}
              disabled={savingSchedule || busy}
            >
              <Save className="h-4 w-4" />
              {savingSchedule ? 'Сохранение…' : 'Сохранить'}
            </Button>
          </div>
        </section>
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
              <HardDrive className="h-4 w-4" />
              Резервные копии
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              Копия включает базу PostgreSQL, фотографии комнат и документы; без секретов
              (ТЗ §14). Автоудаления нет (R-D-70).
            </p>
          </div>
          <Button
            onClick={() => void onCreateBackup()}
            disabled={creating || busy || anyRunning}
          >
            <Plus className="h-4 w-4" />
            {creating ? 'Запуск…' : 'Создать копию'}
          </Button>
        </div>

        <div className="mt-3 overflow-hidden rounded-lg border border-slate-200">
          {backupsQuery.isError ? (
            <div className="px-4 py-8 text-center text-sm text-red-600">
              {errorText(backupsQuery.error, 'Не удалось загрузить список копий.')}
            </div>
          ) : backupsQuery.isLoading ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">Загрузка…</div>
          ) : backups.length === 0 ? (
            <div className="px-4 py-8 text-center">
              <p className="text-sm font-medium text-slate-700">Копий пока нет</p>
              <p className="mt-1 text-sm text-slate-500">
                Создайте первую копию кнопкой «Создать копию».
              </p>
            </div>
          ) : (
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  {['Создана', 'Тип', 'Статус', 'Размер', 'Кто', ''].map((header) => (
                    <th
                      key={header}
                      className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"
                    >
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {backups.map((backup) => (
                  <tr key={backup.id} className="border-b border-slate-100 last:border-b-0">
                    <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
                      {formatTimestamp(backup.startedAt)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {backup.type === 'AUTO' ? 'Авто' : 'Ручная'}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusStyle(
                          backup.status,
                        )}`}
                        title={backup.errorMessage ?? undefined}
                      >
                        {STATUS_LABELS[backup.status]}
                      </span>
                      {backup.errorMessage && (
                        <div className="mt-1 max-w-56 truncate text-xs text-red-600" title={backup.errorMessage}>
                          {backup.errorMessage}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{formatBytes(backup.sizeBytes)}</td>
                    <td className="px-4 py-2.5 text-slate-600">
                      {backup.creator?.username ?? '—'}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      <div className="inline-flex gap-2">
                        <Button
                          className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
                          disabled={busy || anyRunning || backup.status !== 'COMPLETED'}
                          onClick={() => setConfirm({ kind: 'restore', backup })}
                          title="Восстановить данные из этой копии"
                        >
                          <ArchiveRestore className="h-4 w-4" />
                          Восстановить
                        </Button>
                        <Button
                          className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
                          disabled={busy || anyRunning || backup.status === 'RUNNING'}
                          onClick={() => setConfirm({ kind: 'delete', backup })}
                          title="Удалить копию"
                        >
                          <Trash2 className="h-4 w-4" />
                          Удалить
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <ConfirmDialog
        open={confirm?.kind === 'delete'}
        title="Удалить резервную копию?"
        message={`Копия от ${confirm ? formatTimestamp(confirm.backup.startedAt) : ''} будет удалена безвозвратно.`}
        confirmLabel="Удалить"
        danger
        busy={false}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) void onDeleteBackup(confirm.backup);
        }}
      />
      <ConfirmDialog
        open={confirm?.kind === 'restore'}
        title="Восстановить данные из копии?"
        message={
          `Текущие данные будут заменены содержимым копии от ` +
          `${confirm ? formatTimestamp(confirm.backup.startedAt) : ''}.\n` +
          'Backend будет перезапущен, изменения после создания копии будут потеряны. ' +
          'Продолжить?'
        }
        confirmLabel="Восстановить"
        danger
        busy={restoreBusy}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) void onRestoreBackup(confirm.backup);
        }}
      />
    </div>
  );
}

function statusStyle(status: BackupItem['status']): string {
  switch (status) {
    case 'COMPLETED':
      return 'bg-emerald-100 text-emerald-800';
    case 'FAILED':
      return 'bg-red-100 text-red-700';
    default:
      return 'bg-amber-100 text-amber-800';
  }
}

function formatBytes(size: number | null): string {
  if (size === null) return '—';
  if (size < 1024) return `${size} Б`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} КБ`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} МБ`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} ГБ`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ru-RU', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
