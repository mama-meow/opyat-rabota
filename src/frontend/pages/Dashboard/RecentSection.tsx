import { useQuery } from '@tanstack/react-query';
import type { DashboardRecent } from '@shared/types/dashboard';
import { fetchDashboardRecent } from '@/services/dashboard';
import { formatDateRub, formatMoneyRub } from './format';

/**
 * «Последние события» Dashboard (ТЗ §11): заселения, выселения, платежи,
 * административные операции (AuditLog без событий входа/инициализации).
 * Данные — только Backend (API §16.15).
 */

function Loading() {
  return <p className="text-sm text-slate-500">Загрузка…</p>;
}

function ErrorBlock() {
  return <p className="text-sm text-red-600">Не удалось загрузить события.</p>;
}

export function RecentSection() {
  const { data, isLoading, error } = useQuery({
    queryKey: ['dashboard', 'recent'],
    queryFn: () => fetchDashboardRecent(5),
  });

  if (isLoading) return <Loading />;
  if (error || !data) return <ErrorBlock />;

  const recent: DashboardRecent = data;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-4">
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="text-sm font-semibold text-slate-900">Последние заселения</div>
        <ul className="mt-2 divide-y divide-slate-100">
          {recent.checkins.map((row) => (
            <li key={row.id} className="py-2 text-sm">
              <div className="font-medium text-slate-800">{row.fullName}</div>
              <div className="text-xs text-slate-500">
                {row.building}, комната {row.room} · {formatDateRub(row.checkInDate)}
              </div>
            </li>
          ))}
          {recent.checkins.length === 0 && (
            <li className="py-2 text-xs text-slate-400">Нет данных.</li>
          )}
        </ul>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="text-sm font-semibold text-slate-900">Последние выселения</div>
        <ul className="mt-2 divide-y divide-slate-100">
          {recent.checkouts.map((row) => (
            <li key={row.id} className="py-2 text-sm">
              <div className="font-medium text-slate-800">{row.fullName}</div>
              <div className="text-xs text-slate-500">
                {row.building}, комната {row.room} · {formatDateRub(row.checkOutDate)}
              </div>
            </li>
          ))}
          {recent.checkouts.length === 0 && (
            <li className="py-2 text-xs text-slate-400">Нет данных.</li>
          )}
        </ul>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="text-sm font-semibold text-slate-900">Последние платежи</div>
        <ul className="mt-2 divide-y divide-slate-100">
          {recent.payments.map((row) => (
            <li key={row.id} className="py-2 text-sm">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-medium text-slate-800">{row.fullName}</span>
                <span className="text-sm font-semibold text-slate-900">
                  {formatMoneyRub(row.amount)}
                </span>
              </div>
              <div className="text-xs text-slate-500">
                {formatDateRub(row.paymentDate)} · {row.method === 'CASH' ? 'Наличные' : 'Перевод'}{' '}
                · {row.status === 'POSTED' ? 'Проведён' : 'Отменён'}
              </div>
            </li>
          ))}
          {recent.payments.length === 0 && (
            <li className="py-2 text-xs text-slate-400">Нет данных.</li>
          )}
        </ul>
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="text-sm font-semibold text-slate-900">Последние операции</div>
        <ul className="mt-2 divide-y divide-slate-100">
          {recent.adminOperations.map((row) => (
            <li key={row.id} className="py-2 text-sm">
              <div className="font-medium text-slate-800">
                {row.description || row.action}
              </div>
              <div className="text-xs text-slate-500">
                {row.user ? `${row.user} · ` : ''}
                {new Date(row.timestamp).toLocaleString('ru-RU')}
              </div>
            </li>
          ))}
          {recent.adminOperations.length === 0 && (
            <li className="py-2 text-xs text-slate-400">Нет данных.</li>
          )}
        </ul>
      </div>
    </div>
  );
}
