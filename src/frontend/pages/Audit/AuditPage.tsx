import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchAuditLogs } from '@/services/audit';
import { ApiError } from '@/services/auth';
import type { AuditLogItem } from '@shared/types/audit';

/** Человекочитаемые подписи действий (ТЗ §12); неизвестные — как есть. */
const ACTION_LABELS: Record<string, string> = {
  API_MUTATION: 'Изменение API (страховка)',
  SETUP_FIRST_ADMIN: 'Создание первого администратора',
  AUTH_LOGIN: 'Вход в систему',
  AUTH_LOGOUT: 'Выход из системы',
  AUTH_CHANGE_PASSWORD: 'Смена пароля',
  USER_CREATE: 'Создание пользователя',
  USER_UPDATE: 'Изменение пользователя',
  USER_RESET_PASSWORD: 'Сброс пароля',
  STUDENT_CREATE: 'Создание студента',
  STUDENT_UPDATE: 'Изменение студента',
  STUDENT_ARCHIVE: 'Архивация студента',
  STUDENT_RESTORE: 'Восстановление студента',
  STUDENT_DOCUMENT_UPLOAD: 'Загрузка документа',
  STUDENT_DOCUMENT_DELETE: 'Удаление документа',
  ACCOMMODATION_CHECK_IN: 'Заселение',
  ACCOMMODATION_CHECK_OUT: 'Выселение',
  ACCOMMODATION_RELOCATE: 'Переселение',
  ACCOMMODATION_CANCEL: 'Отмена заселения',
  ROOM_CREATE: 'Создание комнаты',
  ROOM_UPDATE: 'Изменение комнаты',
  ROOM_PHOTO_UPLOAD: 'Загрузка фото комнаты',
  ROOM_PHOTO_SET_MAIN: 'Назначение главного фото',
  ROOM_PHOTO_DELETE: 'Удаление фото комнаты',
  FLOOR_CREATE: 'Создание этажа',
  FLOOR_UPDATE: 'Изменение этажа',
  BUILDING_CREATE: 'Создание корпуса',
  BUILDING_UPDATE: 'Изменение корпуса',
  DORMITORY_CREATE: 'Создание общежития',
  DORMITORY_UPDATE: 'Изменение общежития',
  TARIFF_CREATE: 'Создание тарифа',
  TARIFF_UPDATE: 'Изменение тарифа',
  CHARGE_CREATE: 'Начисление',
  CHARGE_AUTO_GENERATE: 'Автоначисление',
  PAYMENT_REGISTER: 'Регистрация платежа',
  PAYMENT_CANCEL: 'Отмена платежа',
  ADJUSTMENT_CREATE: 'Корректировка',
  FINANCE_PERIOD_CLOSE: 'Закрытие периода',
  FINANCE_PERIOD_REOPEN: 'Открытие периода',
  REPORT_EXPORT: 'Экспорт отчёта',
  SETTINGS_UPDATE: 'Изменение настройки',
  BACKUP_CREATE: 'Создание резервной копии',
  BACKUP_DELETE: 'Удаление резервной копии',
  RESTORE_PREPARE: 'Подготовка восстановления',
  RESTORE_COMPLETE: 'Восстановление завершено',
  RESTORE_ABORT: 'Восстановление отменено',
};

/** Действия в фильтре — белый список API (без произвольного текста). */
const FILTERABLE_ACTIONS = Array.from(new Set(Object.keys(ACTION_LABELS)));

/**
 * Журнал действий (ТЗ §12, API §16.17): только чтение (роль A),
 * фильтры и пагинация на сервере, детали снимков — по строке.
 */
export function AuditPage() {
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Смена фильтров — на первую страницу
  useEffect(() => {
    setPage(0);
  }, [action, entityType, dateFrom, dateTo, pageSize]);

  const params = useMemo(
    () => ({
      page: page + 1,
      limit: pageSize,
      action,
      entityType,
      dateFrom,
      dateTo,
    }),
    [page, pageSize, action, entityType, dateFrom, dateTo],
  );

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['audit-logs', params],
    queryFn: () => fetchAuditLogs(params),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Журнал действий</h1>
        <p className="mt-0.5 text-sm text-slate-500">
          Только чтение (ТЗ §12): изменение и удаление записей через интерфейс
          недоступны
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <select
          value={action}
          onChange={(e) => setAction(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          aria-label="Фильтр по действию"
        >
          <option value="">Все действия</option>
          {FILTERABLE_ACTIONS.map((code) => (
            <option key={code} value={code}>
              {ACTION_LABELS[code]}
            </option>
          ))}
        </select>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={entityType}
            onChange={(e) => setEntityType(e.target.value)}
            placeholder="Тип объекта (Student, Room…)"
            className="w-56 rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-slate-500"
            aria-label="Фильтр по типу объекта"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          С
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          По
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </label>
        {(action || entityType || dateFrom || dateTo) && (
          <Button
            className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
            onClick={() => {
              setAction('');
              setEntityType('');
              setDateFrom('');
              setDateTo('');
            }}
          >
            Сбросить
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {error ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-sm text-red-600">
              {error instanceof ApiError
                ? error.message
                : 'Не удалось загрузить журнал действий.'}
            </p>
            <Button
              className="bg-slate-100 text-slate-700 hover:bg-slate-200"
              onClick={() => void refetch()}
            >
              Повторить
            </Button>
          </div>
        ) : isLoading ? (
          <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-medium text-slate-700">Записей нет</p>
            <p className="mt-1 text-sm text-slate-500">
              {action || entityType || dateFrom || dateTo
                ? 'Измените фильтры.'
                : 'Журнал заполняется по мере действий пользователей.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                {['Время', 'Пользователь', 'Действие', 'Объект', 'Описание', ''].map(
                  (header) => (
                    <th
                      key={header}
                      className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"
                    >
                      {header}
                    </th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <LogRow
                  key={row.id}
                  row={row}
                  expanded={expandedId === row.id}
                  onToggle={() =>
                    setExpandedId((current) => (current === row.id ? null : row.id))
                  }
                />
              ))}
            </tbody>
          </table>
        )}
      </div>

      {meta && meta.total > 0 && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Всего: {meta.total} · Страница {meta.page} из {Math.max(meta.totalPages, 1)}
            {isFetching && !isLoading ? ' · обновление…' : ''}
          </span>
          <div className="flex items-center gap-2">
            <Button
              className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
              Назад
            </Button>
            <Button
              className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
              disabled={page + 1 >= pageCount}
              onClick={() => setPage((p) => p + 1)}
            >
              Вперёд
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function LogRow({
  row,
  expanded,
  onToggle,
}: {
  row: AuditLogItem;
  expanded: boolean;
  onToggle: () => void;
}) {
  const hasDetails =
    (row.previousValues && Object.keys(row.previousValues).length > 0) ||
    (row.newValues && Object.keys(row.newValues).length > 0);

  return (
    <>
      <tr
        className={`border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50 ${
          expanded ? 'bg-slate-50' : ''
        }`}
        onClick={hasDetails ? onToggle : undefined}
      >
        <td className="whitespace-nowrap px-4 py-2.5 text-slate-700">
          {formatTimestamp(row.timestamp)}
        </td>
        <td className="px-4 py-2.5 text-slate-700">
          {row.user ? row.user.username : '—'}
        </td>
        <td className="px-4 py-2.5">
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {ACTION_LABELS[row.action] ?? row.action}
          </span>
        </td>
        <td className="px-4 py-2.5 text-slate-700">
          {row.entityType}
          {row.entityId && (
            <span className="ml-1 text-xs text-slate-400" title={row.entityId}>
              #{row.entityId.slice(0, 8)}
            </span>
          )}
        </td>
        <td className="max-w-md truncate px-4 py-2.5 text-slate-600" title={row.description ?? ''}>
          {row.description ?? '—'}
        </td>
        <td className="px-4 py-2.5 text-right">
          {hasDetails && (
            <span className="text-xs font-medium text-slate-500">
              {expanded ? 'Скрыть' : 'Детали'}
            </span>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="border-b border-slate-100 bg-slate-50">
          <td colSpan={6} className="px-4 py-3">
            <div className="grid gap-3 md:grid-cols-2">
              <Snapshot
                title="До (previousValues)"
                values={row.previousValues}
              />
              <Snapshot title="После (newValues)" values={row.newValues} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function Snapshot({
  title,
  values,
}: {
  title: string;
  values: Record<string, unknown> | null;
}) {
  const empty = !values || Object.keys(values).length === 0;
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
      </div>
      {empty ? (
        <div className="mt-1 text-sm text-slate-400">нет данных</div>
      ) : (
        <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-white p-2 text-xs text-slate-700 ring-1 ring-slate-200">
          {JSON.stringify(values, null, 2)}
        </pre>
      )}
    </div>
  );
}

/** Локальное время из ISO-строки Backend. */
function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('ru-RU', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
