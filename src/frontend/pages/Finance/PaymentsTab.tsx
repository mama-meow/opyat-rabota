import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchStudents } from '@/services/students';
import { fetchCharges, fetchPayment, fetchPayments, cancelPayment, createPayment } from '@/services/finance';
import type { ChargeView, PaymentView } from '@shared/types/finance';
import { useAuth } from '@/auth/AuthContext';
import { Field, Modal, inputClass } from './Modal';
import { formatDateRu, formatRub, localToday } from './format';

const METHOD_LABELS: Record<string, string> = {
  CASH: 'Наличные',
  BANK_TRANSFER: 'Банковский перевод',
};

function PaymentStatusBadge({ status }: { status: string }) {
  const style =
    status === 'POSTED'
      ? 'bg-emerald-100 text-emerald-800'
      : 'bg-slate-100 text-slate-600';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {status === 'POSTED' ? 'Проведён' : 'Отменён'}
    </span>
  );
}

/**
 * Вкладка «Платежи» (§16.11, ТЗ §9.4): чтение/регистрация — A/C,
 * отмена — только A (R-D-59); ручные распределения — только A (R-D-63),
 * для C всегда авто-FIFO; отмена — компенсация без удаления (№7).
 */
export function PaymentsTab() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [method, setMethod] = useState('');
  const [status, setStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const [registerOpen, setRegisterOpen] = useState(false);
  const [detail, setDetail] = useState<PaymentView | null>(null);
  const [cancelRecord, setCancelRecord] = useState<PaymentView | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, method, status, dateFrom, dateTo }),
    [page, pageSize, method, status, dateFrom, dateTo],
  );

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['payments', params],
    queryFn: () =>
      fetchPayments({
        ...params,
        method: method as 'CASH' | 'BANK_TRANSFER' | undefined,
        status: status as 'POSTED' | 'REVERSED' | undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  async function invalidate() {
    for (const key of [['payments'], ['charges'], ['finance'], ['students'], ['student']]) {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  }

  async function confirmCancel() {
    if (!cancelRecord) return;
    setCancelBusy(true);
    setActionError('');
    try {
      await cancelPayment(cancelRecord.id, cancelReason);
      setCancelRecord(null);
      setCancelReason('');
      await invalidate();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : 'Не удалось отменить платёж.');
    } finally {
      setCancelBusy(false);
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="pay-method">
            Способ
          </label>
          <select
            id="pay-method"
            value={method}
            onChange={(e) => {
              setMethod(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-48`}
          >
            <option value="">Все</option>
            <option value="CASH">Наличные</option>
            <option value="BANK_TRANSFER">Банковский перевод</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="pay-status">
            Статус
          </label>
          <select
            id="pay-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-40`}
          >
            <option value="">Все</option>
            <option value="POSTED">Проведён</option>
            <option value="REVERSED">Отменён</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="pay-from">
            Дата с
          </label>
          <input
            id="pay-from"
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
          <label className="block text-xs font-medium text-slate-600" htmlFor="pay-to">
            по
          </label>
          <input
            id="pay-to"
            type="date"
            value={dateTo}
            onChange={(e) => {
              setDateTo(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-40`}
          />
        </div>
        <div className="ml-auto">
          <Button onClick={() => setRegisterOpen(true)}>
            <Plus className="mr-1 h-4 w-4" /> Регистрировать платёж
          </Button>
        </div>
      </div>

      {actionError && <p className="mb-2 text-sm text-red-600">{actionError}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <th className="px-3 py-2">Дата</th>
              <th className="px-3 py-2">Студент</th>
              <th className="px-3 py-2">Способ</th>
              <th className="px-3 py-2 text-right">Сумма</th>
              <th className="px-3 py-2">Статус</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  Загрузка…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  {loadError ? 'Не удалось загрузить платежи.' : 'Платежей не найдено.'}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="cursor-pointer border-b border-slate-100 hover:bg-slate-50"
                  onClick={() => setDetail(row)}
                >
                  <td className="px-3 py-2">{formatDateRu(row.paymentDate)}</td>
                  <td className="px-3 py-2">{row.fullName ?? row.studentId.slice(0, 8)}</td>
                  <td className="px-3 py-2">{METHOD_LABELS[row.method] ?? row.method}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.amount)}</td>
                  <td className="px-3 py-2">
                    <PaymentStatusBadge status={row.status} />
                  </td>
                  <td className="px-3 py-2 text-right">
                    {isAdmin && row.status === 'POSTED' && (
                      <button
                        type="button"
                        className="text-red-600 hover:text-red-800"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCancelRecord(row);
                          setCancelReason('');
                        }}
                        title="Отменить платёж (компенсация)"
                      >
                        <XCircle className="h-4 w-4" />
                      </button>
                    )}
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

      <RegisterPaymentDialog
        open={registerOpen}
        isAdmin={isAdmin}
        onClose={() => setRegisterOpen(false)}
        onSaved={async () => {
          setRegisterOpen(false);
          await invalidate();
        }}
      />

      <PaymentDetailDialog payment={detail} onClose={() => setDetail(null)} />

      <Modal
        open={Boolean(cancelRecord)}
        title="Отмена платежа"
        description="Компенсация: платёж получает статус «Отменён», распределения снимаются; запись не удаляется (№7)."
        busy={cancelBusy}
        onClose={() => setCancelRecord(null)}
        footer={
          <>
            <Button
              className="bg-slate-100 text-slate-700 hover:bg-slate-200"
              onClick={() => setCancelRecord(null)}
              disabled={cancelBusy}
            >
              Отмена
            </Button>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              onClick={() => void confirmCancel()}
              disabled={cancelBusy || cancelReason.trim().length === 0}
            >
              {cancelBusy ? 'Выполняется…' : 'Отменить платёж'}
            </Button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          Платёж: {cancelRecord ? formatRub(cancelRecord.amount) : ''} ·{' '}
          {cancelRecord ? formatDateRu(cancelRecord.paymentDate) : ''}
        </p>
        <Field label="Причина отмены" htmlFor="cancel-reason">
          <input
            id="cancel-reason"
            value={cancelReason}
            onChange={(e) => setCancelReason(e.target.value)}
            placeholder="Ошибка кассира и т.п."
            className={inputClass}
          />
        </Field>
        {actionError && <p className="text-sm text-red-600">{actionError}</p>}
      </Modal>
    </div>
  );
}

// ---------- регистрация платежа (A/C) ----------

function RegisterPaymentDialog({
  open,
  isAdmin,
  onClose,
  onSaved,
}: {
  open: boolean;
  isAdmin: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [search, setSearch] = useState('');
  const [studentId, setStudentId] = useState('');
  const [amount, setAmount] = useState('');
  const [paymentDate, setPaymentDate] = useState(localToday());
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'BANK_TRANSFER'>('CASH');
  const [relatedPeriodStart, setRelatedPeriodStart] = useState('');
  const [description, setDescription] = useState('');
  const [manual, setManual] = useState(false);
  const [allocations, setAllocations] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const students = useQuery({
    queryKey: ['payments', 'register-students', search],
    queryFn: () => fetchStudents({ status: 'ACTIVE', search, limit: 50, sort: 'lastName:asc' }),
    enabled: open,
  });

  const charges = useQuery({
    queryKey: ['payments', 'register-charges', studentId],
    queryFn: () => fetchCharges({ studentId, limit: 100, sort: 'periodStart:asc' }),
    enabled: open && Boolean(studentId) && manual,
  });

  /** Непогашенный остаток: действующая сумма − активные распределения. */
  const remainingOf = (c: ChargeView): number =>
    Math.max(0, Number(c.effectiveAmount) - Number(c.allocatedAmount));

  const openCharges = useMemo(
    () => (charges.data?.data ?? []).filter((c) => remainingOf(c) > 0),
    [charges.data],
  );

  const allocatedTotal = Object.values(allocations).reduce(
    (sum, v) => sum + (Number(v) || 0),
    0,
  );

  const canSubmit =
    Boolean(studentId && amount && paymentDate && !busy) &&
    (!manual || (allocatedTotal > 0 && allocatedTotal <= Number(amount)));

  async function submit() {
    setBusy(true);
    setError('');
    try {
      const payload: Parameters<typeof createPayment>[0] = {
        studentId,
        amount,
        paymentDate,
        paymentMethod,
        ...(relatedPeriodStart ? { relatedPeriodStart } : {}),
        ...(description ? { description } : {}),
      };
      if (manual && isAdmin) {
        payload.allocations = Object.entries(allocations)
          .filter(([, v]) => Number(v) > 0)
          .map(([chargeId, value]) => ({ chargeId, amount: value }));
      }
      await createPayment(payload);
      setStudentId('');
      setAmount('');
      setDescription('');
      setRelatedPeriodStart('');
      setManual(false);
      setAllocations({});
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось зарегистрировать платёж.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Регистрация платежа"
      description={
        isAdmin
          ? 'Распределение: авто-FIFO либо ручной выбор начислений (R-D-63).'
          : 'Распределение по начислениям выполняется автоматически (FIFO, R-D-63).'
      }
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
            {busy ? 'Выполняется…' : 'Зарегистрировать'}
          </Button>
        </>
      }
    >
      <Field label="Студент" htmlFor="pay-student">
        <input
          id="pay-student"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по ФИО…"
          className={inputClass}
        />
        <select
          value={studentId}
          onChange={(e) => {
            setStudentId(e.target.value);
            setAllocations({});
          }}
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
      <div className="grid grid-cols-2 gap-3">
        <Field label="Сумма, ₽" htmlFor="pay-amount">
          <input
            id="pay-amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="2000.00"
            inputMode="decimal"
            className={inputClass}
          />
        </Field>
        <Field label="Дата платежа" htmlFor="pay-date">
          <input
            id="pay-date"
            type="date"
            value={paymentDate}
            max={localToday()}
            onChange={(e) => setPaymentDate(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field
        label="Связанный расчётный период (необязательно, ТЗ §9.4)"
        htmlFor="pay-period"
      >
        <input
          id="pay-period"
          type="date"
          value={relatedPeriodStart}
          onChange={(e) => setRelatedPeriodStart(e.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label="Способ оплаты" htmlFor="pay-method-select">
        <select
          id="pay-method-select"
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value as 'CASH' | 'BANK_TRANSFER')}
          className={inputClass}
        >
          <option value="CASH">Наличные</option>
          <option value="BANK_TRANSFER">Банковский перевод</option>
        </select>
      </Field>
      <Field label="Описание (необязательно)" htmlFor="pay-desc">
        <input
          id="pay-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={inputClass}
        />
      </Field>

      {isAdmin && (
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={manual}
            onChange={(e) => {
              setManual(e.target.checked);
              setAllocations({});
            }}
          />
          Ручной выбор начислений (иначе авто-FIFO)
        </label>
      )}

      {manual && isAdmin && studentId && (
        <div className="rounded-md border border-slate-200 p-2">
          <p className="mb-1 text-xs font-medium text-slate-500">
            Непогашенные начисления · распределено {formatRub(allocatedTotal)} из{' '}
            {formatRub(Number(amount) || 0)}
          </p>
          {charges.isLoading ? (
            <p className="text-sm text-slate-500">Загрузка начислений…</p>
          ) : openCharges.length === 0 ? (
            <p className="text-sm text-slate-500">Непогашенных начислений нет.</p>
          ) : (
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {openCharges.map((c) => (
                <li key={c.id} className="flex items-center gap-2 text-sm">
                  <span className="flex-1 text-slate-700">
                    {formatDateRu(c.periodStart)} · остаток {formatRub(remainingOf(c))}
                  </span>
                  <input
                    value={allocations[c.id] ?? ''}
                    onChange={(e) =>
                      setAllocations((prev) => ({ ...prev, [c.id]: e.target.value }))
                    }
                    placeholder="0.00"
                    inputMode="decimal"
                    aria-label={`Распределение на начисление ${c.periodStart}`}
                    className="w-24 rounded-md border border-slate-300 px-2 py-1 text-right text-sm outline-none focus:border-slate-500"
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}

// ---------- карточка платежа с распределениями ----------

function PaymentDetailDialog({
  payment,
  onClose,
}: {
  payment: PaymentView | null;
  onClose: () => void;
}) {
  const { data } = useQuery({
    queryKey: ['payments', 'detail', payment?.id],
    queryFn: () => fetchPayment(payment!.id),
    enabled: Boolean(payment),
  });
  const row = data ?? payment;
  if (!row) return null;

  return (
    <Modal open={Boolean(payment)} title="Платёж" onClose={onClose}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <dt className="text-slate-500">Дата</dt>
        <dd className="text-slate-900">{formatDateRu(row.paymentDate)}</dd>
        <dt className="text-slate-500">Студент</dt>
        <dd className="text-slate-900">{row.fullName ?? row.studentId.slice(0, 8)}</dd>
        <dt className="text-slate-500">Способ</dt>
        <dd className="text-slate-900">{METHOD_LABELS[row.method] ?? row.method}</dd>
        <dt className="text-slate-500">Сумма</dt>
        <dd className="text-slate-900">{formatRub(row.amount)}</dd>
        <dt className="text-slate-500">Статус</dt>
        <dd className="text-slate-900">
          <PaymentStatusBadge status={row.status} />
        </dd>
        {row.relatedPeriodStart && (
          <>
            <dt className="text-slate-500">Связанный период</dt>
            <dd className="text-slate-900">с {formatDateRu(row.relatedPeriodStart)}</dd>
          </>
        )}
        {row.description && (
          <>
            <dt className="text-slate-500">Описание</dt>
            <dd className="text-slate-900">{row.description}</dd>
          </>
        )}
      </dl>
      {(row.allocations?.length ?? 0) > 0 && (
        <div>
          <h3 className="mt-3 text-sm font-medium text-slate-700">Распределения по начислениям</h3>
          <ul className="mt-1 divide-y divide-slate-100 text-sm">
            {row.allocations!.map((a) => (
              <li key={a.id} className="flex justify-between py-1">
                <span className="text-slate-600">
                  {a.chargePeriodStart ? formatDateRu(a.chargePeriodStart) : a.chargeId.slice(0, 8)}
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
