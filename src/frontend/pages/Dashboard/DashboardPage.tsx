import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { API_PREFIX } from '@shared/constants/api';
import type { HealthData } from '@shared/types/health';
import { useAuth } from '@/auth/AuthContext';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { apiRequest, unwrapData } from '@/services/api';
import { fetchDashboardSummary } from '@/services/dashboard';
import { formatRub } from '../Finance/format';
import { ChartsSection } from './ChartsSection';
import { RecentSection } from './RecentSection';

/**
 * Dashboard (ТЗ §11, этап Э8): 7 карточек, 4 графика, последние события.
 * Все значения — агрегаты Backend (API §16.15), без демо-чисел.
 * Компактный статус — вместо прежней главной страницы (Э3).
 */

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Администратор',
  COMMANDANT: 'Комендант',
};

async function fetchHealth(): Promise<HealthData | null> {
  const result = await apiRequest({ method: 'GET', path: `${API_PREFIX}/health` });
  return unwrapData<HealthData>(result);
}

function SummaryCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-2 text-2xl font-semibold text-slate-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

/** Компактный статус вместо HomePage: Backend, БД, версия, пользователь. */
function StatusBar() {
  const status = useBackendStatus();
  const { user } = useAuth();
  const { data } = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    refetchInterval: 60_000,
  });

  const stateLabel =
    status.state === 'up'
      ? 'Запущен'
      : status.state === 'starting'
        ? 'Запуск…'
        : 'Недоступен';

  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-1 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs text-slate-600 shadow-sm">
      <span>
        Backend: <span className="font-medium text-slate-900">{stateLabel}</span>
        {status.message ? ` · ${status.message}` : ''}
      </span>
      <span>
        PostgreSQL:{' '}
        <span className="font-medium text-slate-900">
          {data?.db === 'up' ? 'Подключена' : data?.db === 'down' ? 'Недоступна' : '—'}
        </span>
      </span>
      <span>
        Версия API: <span className="font-medium text-slate-900">{data?.version ?? '—'}</span>
      </span>
      {user && (
        <span>
          Пользователь:{' '}
          <span className="font-medium text-slate-900">
            {user.username} ({ROLE_LABELS[user.role] ?? user.role})
          </span>
        </span>
      )}
    </div>
  );
}

export function DashboardPage() {
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['dashboard', 'summary'],
    queryFn: fetchDashboardSummary,
  });

  const cards: Array<{ label: string; value: string; hint?: string }> = data
    ? [
        { label: 'Всего студентов', value: String(data.totalStudents), hint: 'Только активные' },
        { label: 'Проживают сейчас', value: String(data.currentResidents) },
        { label: 'Свободные места', value: String(data.freeBeds) },
        { label: 'Занятые комнаты', value: String(data.occupiedRooms) },
        { label: 'Свободные комнаты', value: String(data.freeRooms) },
        { label: 'Должников', value: String(data.debtorsCount), hint: 'Долг > 0 (R-D-58)' },
        { label: 'Общая задолженность', value: formatRub(data.totalDebt) },
      ]
    : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Главная</h1>
          <p className="mt-1 text-sm text-slate-500">
            Сводка общежития: карточки, графики и последние события.
          </p>
        </div>
        <div className="flex items-end gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-600" htmlFor="dash-from">
              Период с
            </label>
            <input
              id="dash-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 w-40 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600" htmlFor="dash-to">
              по
            </label>
            <input
              id="dash-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 w-40 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => {
              setDateFrom('');
              setDateTo('');
            }}
            className="rounded-md border border-slate-300 px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-50"
          >
            Сбросить
          </button>
        </div>
      </div>

      <StatusBar />

      {isLoading ? (
        <p className="text-sm text-slate-500">Загрузка показателей…</p>
      ) : error || !data ? (
        <p className="text-sm text-red-600">Не удалось загрузить показатели Dashboard.</p>
      ) : (
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4 xl:grid-cols-7">
          {cards.map((card) => (
            <SummaryCard key={card.label} {...card} />
          ))}
        </div>
      )}

      <ChartsSection dateFrom={dateFrom} dateTo={dateTo} />

      <RecentSection />
    </div>
  );
}
