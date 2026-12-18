import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type {
  CheckinsPoint,
  ChargesVsPaymentsPoint,
  OccupancyPoint,
  PaymentsPoint,
} from '@shared/types/dashboard';
import { fetchDashboardChart } from '@/services/dashboard';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

/**
 * 4 графика Dashboard (ТЗ §11): динамика заселений, загруженность корпусов,
 * динамика платежей, начисления/поступления. Данные — только Backend
 * (API §16.15); диапазон по умолчанию — последние 12 месяцев.
 */

const MONTHS_RU = [
  'янв',
  'фев',
  'мар',
  'апр',
  'май',
  'июн',
  'июл',
  'авг',
  'сен',
  'окт',
  'ноя',
  'дек',
];

/** `2026-03` → `март 2026` / `03.2026` для оси X. */
function monthLabel(period: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(period);
  if (!match) return period;
  const month = MONTHS_RU[Number(match[2]) - 1] ?? match[2];
  return `${month} ${match[1].slice(2)}`;
}

const axisTick = { fontSize: 11, fill: '#64748b' };

function ChartCard({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-sm font-semibold text-slate-900">{title}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}
      <div className="mt-3 h-56">{children}</div>
    </div>
  );
}

function ChartError() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-red-600">
      Не удалось загрузить график.
    </div>
  );
}

function ChartLoading() {
  return (
    <div className="flex h-full items-center justify-center text-sm text-slate-500">
      Загрузка…
    </div>
  );
}

interface ChartsSectionProps {
  dateFrom: string;
  dateTo: string;
}

export function ChartsSection({ dateFrom, dateTo }: ChartsSectionProps) {
  const query = { dateFrom: dateFrom || undefined, dateTo: dateTo || undefined };

  const checkins = useQuery({
    queryKey: ['dashboard', 'charts', 'checkins', dateFrom, dateTo],
    queryFn: () => fetchDashboardChart('checkins', query.dateFrom, query.dateTo),
  });
  const occupancy = useQuery({
    queryKey: ['dashboard', 'charts', 'occupancy'],
    queryFn: () => fetchDashboardChart('occupancy'),
  });
  const payments = useQuery({
    queryKey: ['dashboard', 'charts', 'payments', dateFrom, dateTo],
    queryFn: () => fetchDashboardChart('payments', query.dateFrom, query.dateTo),
  });
  const chargesVsPayments = useQuery({
    queryKey: ['dashboard', 'charts', 'chargesVsPayments', dateFrom, dateTo],
    queryFn: () => fetchDashboardChart(
      'chargesVsPayments',
      query.dateFrom,
      query.dateTo,
    ),
  });

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <ChartCard title="Динамика заселений" hint="Количество заселений по месяцам">
        {checkins.isLoading ? (
          <ChartLoading />
        ) : checkins.error || !checkins.data ? (
          <ChartError />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={(checkins.data as { points: CheckinsPoint[] }).points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="period" tickFormatter={monthLabel} tick={axisTick} />
              <YAxis allowDecimals={false} tick={axisTick} width={40} />
              <Tooltip formatter={(value) => [String(value), 'Заселений']} />
              <Bar dataKey="count" fill="#2563eb" radius={[3, 3, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard title="Загруженность корпусов" hint="Снимок на текущий момент">
        {occupancy.isLoading ? (
          <ChartLoading />
        ) : occupancy.error || !occupancy.data ? (
          <ChartError />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={(occupancy.data as { points: OccupancyPoint[] }).points}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="name" tick={axisTick} />
              <YAxis allowDecimals={false} tick={axisTick} width={40} />
              <Tooltip formatter={(value, name) => [String(value), name === 'occupied' ? 'Занято' : 'Свободно']} />
              <Legend formatter={(value) => (value === 'occupied' ? 'Занято' : 'Свободно')} />
              <Bar dataKey="occupied" stackId="beds" fill="#2563eb" />
              <Bar dataKey="free" stackId="beds" fill="#cbd5e1" />
            </BarChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard title="Динамика платежей" hint="Проведённые платежи по месяцам">
        {payments.isLoading ? (
          <ChartLoading />
        ) : payments.error || !payments.data ? (
          <ChartError />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={(payments.data as { points: PaymentsPoint[] }).points.map((p) => ({
                ...p,
                value: Number(p.amount),
              }))}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="period" tickFormatter={monthLabel} tick={axisTick} />
              <YAxis tick={axisTick} width={70} tickFormatter={(v: number) => String(Math.round(v))} />
              <Tooltip formatter={(value) => [formatMoney(String(value)), 'Сумма']} />
              <Line type="monotone" dataKey="value" stroke="#16a34a" strokeWidth={2} dot={false} />
            </LineChart>
          </ResponsiveContainer>
        )}
      </ChartCard>

      <ChartCard title="Начисления и поступления" hint="Эффективные начисления против платежей">
        {chargesVsPayments.isLoading ? (
          <ChartLoading />
        ) : chargesVsPayments.error || !chargesVsPayments.data ? (
          <ChartError />
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={(chargesVsPayments.data as { points: ChargesVsPaymentsPoint[] }).points.map(
                (p) => ({ ...p, chargedValue: Number(p.charged), paidValue: Number(p.paid) }),
              )}
            >
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="period" tickFormatter={monthLabel} tick={axisTick} />
              <YAxis tick={axisTick} width={70} tickFormatter={(v: number) => String(Math.round(v))} />
              <Tooltip formatter={(value, name) => [
                formatMoney(String(value)),
                name === 'chargedValue' ? 'Начислено' : 'Оплачено',
              ]} />
              <Legend formatter={(value) => (value === 'chargedValue' ? 'Начислено' : 'Оплачено')} />
              <Bar dataKey="chargedValue" fill="#2563eb" />
              <Bar dataKey="paidValue" fill="#16a34a" />
            </BarChart>
          </ResponsiveContainer>
        )}
      </ChartCard>
    </div>
  );
}

/** `1234.5` → `1 234,50` (суммы Backend — строки Decimal). */
function formatMoney(value: string): string {
  const num = Number(value);
  if (!Number.isFinite(num)) return value;
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(num);
}
