import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchFinanceAnalytics } from '@/services/finance';
import { useAuth } from '@/auth/AuthContext';
import { inputClass } from './Modal';
import { formatRub } from './format';

/**
 * Блок аналитики (§16.14, R-D-61): только ADMIN (R-D-59); даты ограничивают
 * только «начислено/оплачено за период», долг и должники — за всё время (R-D-58).
 */
export function AnalyticsSection() {
  const { user } = useAuth();
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const { data, isLoading, error } = useQuery({
    queryKey: ['finance', 'analytics', dateFrom, dateTo],
    queryFn: () => fetchFinanceAnalytics(dateFrom || undefined, dateTo || undefined),
    enabled: user?.role === 'ADMIN',
  });

  if (user?.role !== 'ADMIN') return null;

  const cards: Array<{ label: string; value: string; hint?: string }> = data
    ? [
        { label: 'Начислено за период', value: formatRub(data.chargedInPeriod) },
        { label: 'Оплачено за период', value: formatRub(data.paidInPeriod) },
        {
          label: 'Должников (за всё время)',
          value: String(data.debtorsCount),
          hint: 'Долг > 0 без учёта периодов (R-D-58)',
        },
        {
          label: 'Частично оплачивают',
          value: String(data.partiallyPaidCount),
          hint: 'Есть начисления с неполным погашением',
        },
      ]
    : [];

  return (
    <div className="mb-4 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="an-from">
            Начислено/оплачено с
          </label>
          <input
            id="an-from"
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className={`${inputClass} mt-1 w-40`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="an-to">
            по
          </label>
          <input
            id="an-to"
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className={`${inputClass} mt-1 w-40`}
          />
        </div>
        <p className="text-xs text-slate-500">
          Дата фильтрует только показатели периода; должники считаются за всё время.
        </p>
      </div>

      {isLoading ? (
        <p className="mt-3 text-sm text-slate-500">Загрузка показателей…</p>
      ) : error ? (
        <p className="mt-3 text-sm text-red-600">Не удалось загрузить аналитику.</p>
      ) : (
        <dl className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((card) => (
            <div key={card.label} className="rounded-md bg-slate-50 p-3">
              <dt className="text-xs font-medium text-slate-500">{card.label}</dt>
              <dd className="mt-1 text-lg font-semibold text-slate-900">{card.value}</dd>
              {card.hint && <p className="mt-0.5 text-xs text-slate-400">{card.hint}</p>}
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}
