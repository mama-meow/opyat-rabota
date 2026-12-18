import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchStudents } from '@/services/students';
import { fetchAdjustments, fetchCharges, fetchPayments, createAdjustment } from '@/services/finance';
import type { AdjustmentType } from '@shared/types/finance';
import { Field, Modal, inputClass } from './Modal';
import { formatDateRu, formatRub, localToday } from './format';

const TYPE_LABELS: Record<AdjustmentType, string> = {
  CHARGE_CORRECTION: 'Корректировка начисления',
  PAYMENT_CANCELLATION: 'Отмена платежа',
  REFUND: 'Возврат',
  WRITE_OFF: 'Списание',
  PAYMENT_REALLOCATION: 'Перераспределение',
};

/** Какие ссылки требует тип (chk_fa_refs, R-D-65). */
function refsFor(type: AdjustmentType): { charge: boolean; payment: boolean; target: boolean } {
  switch (type) {
    case 'CHARGE_CORRECTION':
    case 'WRITE_OFF':
      return { charge: true, payment: false, target: false };
    case 'PAYMENT_CANCELLATION':
    case 'REFUND':
      return { charge: false, payment: true, target: false };
    case 'PAYMENT_REALLOCATION':
      return { charge: false, payment: true, target: true };
  }
}

/**
 * Вкладка «Корректировки» (§16.12, ТЗ §9.5, только A по R-D-59):
 * список + создание с побочными эффектами R-D-65; операции неизменяемы.
 */
export function AdjustmentsTab() {
  const queryClient = useQueryClient();

  const [type, setType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState('');

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, type, dateFrom, dateTo }),
    [page, pageSize, type, dateFrom, dateTo],
  );

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['adjustments', params],
    queryFn: () =>
      fetchAdjustments({
        ...params,
        type: type as import('@shared/types/finance').AdjustmentType | undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  async function invalidate() {
    for (const key of [['adjustments'], ['charges'], ['payments'], ['finance'], ['students'], ['student']]) {
      await queryClient.invalidateQueries({ queryKey: key });
    }
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="adj-type">
            Тип
          </label>
          <select
            id="adj-type"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-64`}
          >
            <option value="">Все</option>
            {(Object.keys(TYPE_LABELS) as AdjustmentType[]).map((t) => (
              <option key={t} value={t}>
                {TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="adj-from">
            Дата с
          </label>
          <input
            id="adj-from"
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
          <label className="block text-xs font-medium text-slate-600" htmlFor="adj-to">
            по
          </label>
          <input
            id="adj-to"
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
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1 h-4 w-4" /> Корректировка
          </Button>
        </div>
      </div>

      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <th className="px-3 py-2">Дата</th>
              <th className="px-3 py-2">Студент</th>
              <th className="px-3 py-2">Тип</th>
              <th className="px-3 py-2 text-right">Сумма</th>
              <th className="px-3 py-2">Причина</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                  Загрузка…
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                  {loadError ? 'Не удалось загрузить корректировки.' : 'Корректировок нет.'}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-b border-slate-100 hover:bg-slate-50">
                  <td className="px-3 py-2">{formatDateRu(row.adjustmentDate)}</td>
                  <td className="px-3 py-2">{row.fullName ?? row.studentId.slice(0, 8)}</td>
                  <td className="px-3 py-2">{TYPE_LABELS[row.type] ?? row.type}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.amount)}</td>
                  <td className="px-3 py-2 text-slate-600">{row.reason}</td>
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

      <AdjustmentDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onSaved={async () => {
          setCreateOpen(false);
          await invalidate();
        }}
      />
    </div>
  );
}

// ---------- создание корректировки (только A) ----------

function AdjustmentDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [type, setType] = useState<AdjustmentType>('CHARGE_CORRECTION');
  const [search, setSearch] = useState('');
  const [studentId, setStudentId] = useState('');
  const [amount, setAmount] = useState('');
  const [chargeId, setChargeId] = useState('');
  const [paymentId, setPaymentId] = useState('');
  const [targetChargeId, setTargetChargeId] = useState('');
  const [reason, setReason] = useState('');
  const [adjustmentDate, setAdjustmentDate] = useState(localToday());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refs = refsFor(type);

  const students = useQuery({
    queryKey: ['adjustments', 'students', search],
    queryFn: () => fetchStudents({ status: 'ACTIVE', search, limit: 50, sort: 'lastName:asc' }),
    enabled: open,
  });

  const charges = useQuery({
    queryKey: ['adjustments', 'charges', studentId],
    queryFn: () => fetchCharges({ studentId, limit: 100, sort: 'periodStart:asc' }),
    enabled: open && Boolean(studentId) && (refs.charge || refs.target),
  });

  const payments = useQuery({
    queryKey: ['adjustments', 'payments', studentId],
    queryFn: () => fetchPayments({ studentId, status: 'POSTED', limit: 100, sort: 'paymentDate:asc' }),
    enabled: open && Boolean(studentId) && refs.payment,
  });

  const openCharges = (charges.data?.data ?? []).filter((c) => c.paymentStatus !== 'paid');
  const postedPayments = payments.data?.data ?? [];

  const canSubmit =
    Boolean(studentId && amount && reason && adjustmentDate && !busy) &&
    (!refs.charge || Boolean(chargeId)) &&
    (!refs.payment || Boolean(paymentId)) &&
    (!refs.target || Boolean(targetChargeId));

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await createAdjustment({
        studentId,
        type,
        amount,
        reason,
        adjustmentDate,
        ...(refs.charge ? { chargeId } : {}),
        ...(refs.payment ? { paymentId } : {}),
        ...(refs.target ? { chargeId: targetChargeId } : {}),
      });
      setStudentId('');
      setAmount('');
      setChargeId('');
      setPaymentId('');
      setTargetChargeId('');
      setReason('');
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось создать корректировку.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Финансовая корректировка"
      description="Побочные эффекты применяются на сервере (R-D-65): отмена платежа, лимиты возврата и остатка."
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
      <Field label="Тип" htmlFor="adj-type-select">
        <select
          id="adj-type-select"
          value={type}
          onChange={(e) => {
            setType(e.target.value as AdjustmentType);
            setChargeId('');
            setPaymentId('');
            setTargetChargeId('');
          }}
          className={inputClass}
        >
          {(Object.keys(TYPE_LABELS) as AdjustmentType[]).map((t) => (
            <option key={t} value={t}>
              {TYPE_LABELS[t]}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Студент" htmlFor="adj-student">
        <input
          id="adj-student"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по ФИО…"
          className={inputClass}
        />
        <select
          value={studentId}
          onChange={(e) => {
            setStudentId(e.target.value);
            setChargeId('');
            setPaymentId('');
            setTargetChargeId('');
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

      {refs.charge && studentId && (
        <Field label="Начисление" htmlFor="adj-charge">
          <select
            id="adj-charge"
            value={chargeId}
            onChange={(e) => setChargeId(e.target.value)}
            className={inputClass}
          >
            <option value="">
              {charges.isLoading ? 'Загрузка…' : '— выберите начисление —'}
            </option>
            {openCharges.map((c) => (
              <option key={c.id} value={c.id}>
                {formatDateRu(c.periodStart)} · остаток{' '}
                {formatRub(Math.max(0, Number(c.effectiveAmount) - Number(c.allocatedAmount)))}
              </option>
            ))}
          </select>
        </Field>
      )}

      {refs.payment && studentId && (
        <Field label="Платёж" htmlFor="adj-payment">
          <select
            id="adj-payment"
            value={paymentId}
            onChange={(e) => setPaymentId(e.target.value)}
            className={inputClass}
          >
            <option value="">
              {payments.isLoading ? 'Загрузка…' : '— выберите платёж —'}
            </option>
            {postedPayments.map((p) => (
              <option key={p.id} value={p.id}>
                {formatDateRu(p.paymentDate)} · {formatRub(p.amount)}
              </option>
            ))}
          </select>
        </Field>
      )}

      {refs.target && studentId && (
        <Field label="Целевое начисление (перераспределение)" htmlFor="adj-target">
          <select
            id="adj-target"
            value={targetChargeId}
            onChange={(e) => setTargetChargeId(e.target.value)}
            className={inputClass}
          >
            <option value="">
              {charges.isLoading ? 'Загрузка…' : '— выберите начисление —'}
            </option>
            {openCharges.map((c) => (
              <option key={c.id} value={c.id}>
                {formatDateRu(c.periodStart)} · остаток{' '}
                {formatRub(Math.max(0, Number(c.effectiveAmount) - Number(c.allocatedAmount)))}
              </option>
            ))}
          </select>
        </Field>
      )}

      <Field
        label={
          type === 'PAYMENT_CANCELLATION'
            ? 'Сумма (равна сумме платежа), ₽'
            : 'Сумма, ₽'
        }
        htmlFor="adj-amount"
      >
        <input
          id="adj-amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.00"
          inputMode="decimal"
          className={inputClass}
        />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Дата корректировки" htmlFor="adj-date">
          <input
            id="adj-date"
            type="date"
            value={adjustmentDate}
            max={localToday()}
            onChange={(e) => setAdjustmentDate(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Причина" htmlFor="adj-reason">
          <input
            id="adj-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Обязательно"
            className={inputClass}
          />
        </Field>
      </div>

      {type === 'PAYMENT_CANCELLATION' && (
        <p className="text-xs text-slate-500">
          Эквивалент отмены платежа: платёж станет «Отменённым», распределения снимутся;
          в общий долг не суммируется (R-D-64/R-D-65).
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
