import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchStudents } from '@/services/students';
import { fetchCharges, createCharge, generateCharges, fetchCharge } from '@/services/finance';
import type { ChargeView } from '@shared/types/finance';
import { useAuth } from '@/auth/AuthContext';
import { Field, Modal, inputClass } from './Modal';
import { formatDateRu, formatRub, lastCompletedMonth, localToday } from './format';

const TYPE_LABELS: Record<string, string> = { AUTO: 'Авто', MANUAL: 'Ручное' };
const STATUS_LABELS: Record<string, string> = {
  open: 'Не оплачено',
  partial: 'Частично',
  paid: 'Оплачено',
};

function PaymentStatusBadge({ status }: { status: string }) {
  const style =
    status === 'paid'
      ? 'bg-emerald-100 text-emerald-800'
      : status === 'partial'
        ? 'bg-amber-100 text-amber-800'
        : 'bg-slate-100 text-slate-600';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

/**
 * Вкладка «Начисления» (§16.10, ТЗ §9.2): чтение — A/C, ручное начисление
 * и генерация — только A (R-D-59); генерация — только завершённые месяцы
 * (R-D-60); повтор без дублей (created/skipped).
 */
export function ChargesTab() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [type, setType] = useState('');
  const [paymentStatus, setPaymentStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const [createOpen, setCreateOpen] = useState(false);
  const [generateOpen, setGenerateOpen] = useState(false);
  const [detail, setDetail] = useState<ChargeView | null>(null);
  const [error, setError] = useState('');

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, type, paymentStatus, dateFrom, dateTo }),
    [page, pageSize, type, paymentStatus, dateFrom, dateTo],
  );

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['charges', params],
    queryFn: () => fetchCharges({ ...params, type: type as 'AUTO' | 'MANUAL' | undefined, paymentStatus: paymentStatus as 'open' | 'partial' | 'paid' | undefined }),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  async function invalidate() {
    for (const key of [['charges'], ['finance'], ['students'], ['student']]) {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="chg-type">
            Тип
          </label>
          <select
            id="chg-type"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-40`}
          >
            <option value="">Все</option>
            <option value="AUTO">Авто</option>
            <option value="MANUAL">Ручные</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="chg-status">
            Оплата
          </label>
          <select
            id="chg-status"
            value={paymentStatus}
            onChange={(e) => {
              setPaymentStatus(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-44`}
          >
            <option value="">Все</option>
            <option value="open">Не оплачено</option>
            <option value="partial">Частично</option>
            <option value="paid">Оплачено</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="chg-from">
            Период с
          </label>
          <input
            id="chg-from"
            type="date"
            value={dateFrom}
            onChange={(e) => {
              setDateFrom(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-40`}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="chg-to">
            по
          </label>
          <input
            id="chg-to"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-40`}
          />
        </div>
        <div className="ml-auto flex gap-2">
          {isAdmin && (
            <>
              <Button
                className="bg-slate-100 text-slate-700 hover:bg-slate-200"
                onClick={() => setCreateOpen(true)}
              >
                <Plus className="mr-1 h-4 w-4" /> Ручное
              </Button>
              <Button onClick={() => setGenerateOpen(true)}>
                <RefreshCw className="mr-1 h-4 w-4" /> Сгенерировать
              </Button>
            </>
          )}
        </div>
      </div>

      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <th className="px-3 py-2">Студент</th>
              <th className="px-3 py-2">Период</th>
              <th className="px-3 py-2">Тип</th>
              <th className="px-3 py-2 text-right">Сумма</th>
              <th className="px-3 py-2 text-right">Действующая</th>
              <th className="px-3 py-2 text-right">Оплачено</th>
              <th className="px-3 py-2">Статус</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  Загрузка…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  {loadError
                    ? 'Не удалось загрузить начисления.'
                    : 'Начислений не найдено.'}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="cursor-pointer border-b border-slate-100 hover:bg-slate-50"
                  onClick={() => setDetail(row)}
                >
                  <td className="px-3 py-2">{row.fullName ?? row.studentId.slice(0, 8)}</td>
                  <td className="px-3 py-2">
                    {formatDateRu(row.periodStart)} — {formatDateRu(row.periodEnd)}
                  </td>
                  <td className="px-3 py-2">{TYPE_LABELS[row.type] ?? row.type}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.amount)}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.effectiveAmount)}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.allocatedAmount)}</td>
                  <td className="px-3 py-2">
                    <PaymentStatusBadge status={row.paymentStatus} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="mt-3 flex items-center justify-between text-sm text-slate-600">
        <span>
          Всего: {meta?.total ?? 0} · стр. {page + 1} из {Math.max(pageCount, 1)}
        </span>
        <div className="flex gap-1">
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={() => setPage((p) => Math.max(0, p - 1))}
            disabled={page === 0}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={() => setPage((p) => Math.min(Math.max(pageCount - 1, 0), p + 1))}
            disabled={page >= pageCount - 1}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <CreateChargeDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={async () => {
          setCreateOpen(false);
          await invalidate();
        }}
      />
      <GenerateDialog
        open={generateOpen}
        onClose={() => setGenerateOpen(false)}
        onSaved={async () => {
          setGenerateOpen(false);
          await invalidate();
        }}
      />
      <ChargeDetailDialog charge={detail} onClose={() => setDetail(null)} />
    </div>
  );
}

// ---------- ручное начисление (только A) ----------

function CreateChargeDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [search, setSearch] = useState('');
  const [studentId, setStudentId] = useState('');
  const [amount, setAmount] = useState('');
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const students = useQuery({
    queryKey: ['charges', 'create-students', search],
    queryFn: () => fetchStudents({ status: 'ACTIVE', search, limit: 50, sort: 'lastName:asc' }),
    enabled: open,
  });

  const canSubmit = Boolean(studentId && amount && periodStart && periodEnd && reason && !busy);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await createCharge({ studentId, amount, periodStart, periodEnd, reason });
      setStudentId('');
      setAmount('');
      setReason('');
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось создать начисление.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Ручное начисление"
      description="Сумма — рубли с двумя знаками; период и проживание проверяются на сервере."
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onClose}
            disabled={busy}
          >
            Отмена
          </Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? 'Выполняется…' : 'Создать'}
          </Button>
        </>
      }
    >
      <Field label="Студент" htmlFor="chg-student">
        <input
          id="chg-student"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по ФИО…"
          className={inputClass}
        />
        <select
          value={studentId}
          onChange={(e) => setStudentId(e.target.value)}
          className={inputClass}
          aria-label="Студент"
        >
          <option value="">
            {students.isLoading ? 'Загрузка…' : '— выберите студента —'}
          </option>
          {students.data?.data.map((s) => (
            <option key={s.id} value={s.id}>
              {[s.lastName, s.firstName, s.middleName].filter(Boolean).join(' ')}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Сумма, ₽" htmlFor="chg-amount">
        <input
          id="chg-amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="3000.00"
          inputMode="decimal"
          className={inputClass}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Начало периода" htmlFor="chg-start">
          <input
            id="chg-start"
            type="date"
            value={periodStart}
            onChange={(e) => setPeriodStart(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Конец периода" htmlFor="chg-end">
          <input
            id="chg-end"
            type="date"
            value={periodEnd}
            max={localToday()}
            onChange={(e) => setPeriodEnd(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field label="Причина" htmlFor="chg-reason">
        <input
          id="chg-reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Например: договаривавшийся пересчёт"
          className={inputClass}
        />
      </Field>
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}

// ---------- генерация (только A, завершённые месяцы R-D-60) ----------

function GenerateDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const last = lastCompletedMonth();
  const [year, setYear] = useState(String(last.year));
  const [month, setMonth] = useState(String(last.month));
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError('');
    setResult('');
    try {
      const data = await generateCharges({ year: Number(year), month: Number(month) });
      setResult(
        `Период ${data.period}: создано ${data.created}, пропущено (уже есть) ${data.skipped}.`,
      );
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось сгенерировать начисления.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Генерация авто-начислений"
      description="Только завершённые календарные месяцы (R-D-60); повтор не создаёт дублей."
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onClose}
            disabled={busy}
          >
            Закрыть
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !year || !month}>
            {busy ? 'Выполняется…' : 'Сгенерировать'}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        <Field label="Год" htmlFor="gen-year">
          <input
            id="gen-year"
            type="number"
            min={2000}
            max={2100}
            value={year}
            onChange={(e) => setYear(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Месяц" htmlFor="gen-month">
          <select
            id="gen-month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className={inputClass}
          >
            {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {result && <p className="text-sm text-emerald-700">{result}</p>}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}

// ---------- карточка начисления с распределениями ----------

function ChargeDetailDialog({
  charge,
  onClose,
}: {
  charge: ChargeView | null;
  onClose: () => void;
}) {
  const { data } = useQuery({
    queryKey: ['charges', 'detail', charge?.id],
    queryFn: () => fetchCharge(charge!.id),
    enabled: Boolean(charge),
  });
  const row = data ?? charge;
  if (!row) return null;

  return (
    <Modal
      open={Boolean(charge)}
      title="Начисление"
      description={row.tariffNameSnapshot}
      onClose={onClose}
    >
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-slate-500">Студент</dt>
        <dd className="text-slate-900">{row.fullName ?? row.studentId.slice(0, 8)}</dd>
        <dt className="text-slate-500">Период</dt>
        <dd className="text-slate-900">
          {formatDateRu(row.periodStart)} — {formatDateRu(row.periodEnd)}
        </dd>
        <dt className="text-slate-500">Сумма</dt>
        <dd className="text-slate-900">{formatRub(row.amount)}</dd>
        <dt className="text-slate-500">Действующая</dt>
        <dd className="text-slate-900">{formatRub(row.effectiveAmount)}</dd>
        <dt className="text-slate-500">Оплачено</dt>
        <dd className="text-slate-900">{formatRub(row.allocatedAmount)}</dd>
        <dt className="text-slate-500">Статус</dt>
        <dd className="text-slate-900">
          <PaymentStatusBadge status={row.paymentStatus} />
        </dd>
        {row.reason && (
          <>
            <dt className="text-slate-500">Причина</dt>
            <dd className="text-slate-900">{row.reason}</dd>
          </>
        )}
      </dl>
      {(row.allocations?.length ?? 0) > 0 && (
        <div>
          <h3 className="mt-3 text-sm font-medium text-slate-700">Распределения платежей</h3>
          <ul className="mt-1 divide-y divide-slate-100 text-sm">
            {row.allocations!.map((a) => (
              <li key={a.id} className="flex justify-between py-1">
                <span className="text-slate-600">
                  {a.paymentDate ? formatDateRu(a.paymentDate) : a.paymentId?.slice(0, 8)}
                  {a.status === 'CANCELLED' && ' (отменено)'}
                </span>
                <span className="text-slate-900">{formatRub(a.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Modal>
  );
}
