import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Unlock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { closeFinancePeriod, fetchFinancePeriods, reopenFinancePeriod } from '@/services/finance';
import { useAuth } from '@/auth/AuthContext';
import { Modal } from './Modal';

const MONTH_NAMES = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

/**
 * Вкладка «Периоды» (§16.13, R-D-18): чтение — A/C, close/reopen —
 * только A; закрытый период блокирует начисления/платежи/корректировки (КП-5).
 */
export function PeriodsTab() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [action, setAction] = useState<{ kind: 'close' | 'reopen'; year: number; month: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['finance-periods'],
    queryFn: fetchFinancePeriods,
  });

  const rows = data ?? [];

  async function confirm() {
    if (!action) return;
    setBusy(true);
    setError('');
    try {
      if (action.kind === 'close') {
        await closeFinancePeriod(action.year, action.month);
      } else {
        await reopenFinancePeriod(action.year, action.month);
      }
      setAction(null);
      await queryClient.invalidateQueries({ queryKey: ['finance-periods'] });
      await queryClient.invalidateQueries({ queryKey: ['finance'] });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Операция с периодом не выполнена.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      {isAdmin && (
        <div className="mb-3 flex items-end gap-3">
          <p className="text-sm text-slate-600">
            Закрытие периода блокирует все финансовые операции в нём (КП-5); повторное
            открытие — тоже только администратором.
          </p>
        </div>
      )}
      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <th className="px-3 py-2">Период</th>
              <th className="px-3 py-2">Статус</th>
              <th className="px-3 py-2">Закрыт</th>
              {isAdmin && <th className="px-3 py-2" />}
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                  Загрузка…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-3 py-6 text-center text-slate-500">
                  {loadError
                    ? 'Не удалось загрузить периоды.'
                    : 'Периодов пока нет — они создаются при первых операциях.'}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-b border-slate-100 hover:bg-slate-50">
                  <td className="px-3 py-2">
                    {MONTH_NAMES[row.month - 1]} {row.year}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        row.status === 'OPEN'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-red-800'
                      }`}
                    >
                      {row.status === 'OPEN' ? 'Открыт' : 'Закрыт'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-slate-600">
                    {row.closedAt ? new Date(row.closedAt).toLocaleString('ru-RU') : '—'}
                  </td>
                  {isAdmin && (
                    <td className="px-3 py-2 text-right">
                      {row.status === 'OPEN' ? (
                        <Button
                          className="bg-slate-100 text-slate-700 hover:bg-slate-200"
                          onClick={() => {
                            setAction({ kind: 'close', year: row.year, month: row.month });
                            setError('');
                          }}
                        >
                          <Lock className="mr-1 h-4 w-4" /> Закрыть
                        </Button>
                      ) : (
                        <Button
                          className="bg-slate-100 text-slate-700 hover:bg-slate-200"
                          onClick={() => {
                            setAction({ kind: 'reopen', year: row.year, month: row.month });
                            setError('');
                          }}
                        >
                          <Unlock className="mr-1 h-4 w-4" /> Открыть
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <Modal
        open={Boolean(action)}
        title={action?.kind === 'close' ? 'Закрытие периода' : 'Повторное открытие периода'}
        description={
          action
            ? `${MONTH_NAMES[action.month - 1]} ${action.year}: ${
                action.kind === 'close'
                  ? 'после закрытия начисления/платежи/корректировки в периоде будут заблокированы (422).'
                  : 'операции в периоде снова станут доступны.'
              }`
            : undefined
        }
        busy={busy}
        onClose={() => setAction(null)}
        footer={
          <>
            <Button
              className="bg-slate-100 text-slate-700 hover:bg-slate-200"
              onClick={() => setAction(null)}
              disabled={busy}
            >
              Отмена
            </Button>
            <Button onClick={() => void confirm()} disabled={busy}>
              {busy ? 'Выполняется…' : action?.kind === 'close' ? 'Закрыть' : 'Открыть'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">Операция фиксируется в журнале аудита.</p>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </Modal>
    </div>
  );
}
