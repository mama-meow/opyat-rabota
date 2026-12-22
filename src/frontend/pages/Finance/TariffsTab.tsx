import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { createTariff, fetchTariffs, updateTariff } from '@/services/finance';
import { fetchStudents } from '@/services/students';
import type { TariffView } from '@shared/types/finance';
import { Field, Modal, inputClass } from './Modal';
import { formatDateRu, formatRub } from './format';

/**
 * Вкладка «Тарифы» (§16.9, ТЗ §9.1, только A по R-D-59): создание,
 * редактирование версией (PATCH закрывает старую версию), изменение
 * не переписывает прошлые начисления — в них остаются снимки.
 */
export function TariffsTab() {
  const queryClient = useQueryClient();

  const [status, setStatus] = useState('');
  const [activeOn, setActiveOn] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);

  const [editRecord, setEditRecord] = useState<TariffView | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [error, setError] = useState('');

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, status, activeOn }),
    [page, pageSize, status, activeOn],
  );

  const { data, isLoading, error: loadError } = useQuery({
    queryKey: ['tariffs', params],
    queryFn: () =>
      fetchTariffs({
        ...params,
        status: status as 'ACTIVE' | 'INACTIVE' | undefined,
      }),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  async function invalidate() {
    await queryClient.invalidateQueries({ queryKey: ['tariffs'] });
    await queryClient.invalidateQueries({ queryKey: ['charges'] });
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="tar-status">
            Статус
          </label>
          <select
            id="tar-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-44`}
          >
            <option value="">Все</option>
            <option value="ACTIVE">Действующие</option>
            <option value="INACTIVE">Закрытые</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-slate-600" htmlFor="tar-active-on">
            Действует на дату
          </label>
          <input
            id="tar-active-on"
            type="date"
            value={activeOn}
            onChange={(e) => {
              setActiveOn(e.target.value);
              setPage(0);
            }}
            className={`${inputClass} mt-1 w-44`}
          />
        </div>
        <div className="ml-auto">
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1 h-4 w-4" /> Создать тариф
          </Button>
        </div>
      </div>

      {error && <p className="mb-2 text-sm text-red-600">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-medium uppercase text-slate-500">
              <th className="px-3 py-2">Название</th>
              <th className="px-3 py-2 text-right">Сумма/мес</th>
              <th className="px-3 py-2">Действует с</th>
              <th className="px-3 py-2">по</th>
              <th className="px-3 py-2">Назначение</th>
              <th className="px-3 py-2">Статус</th>
              <th className="px-3 py-2" />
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
                  {loadError ? 'Не удалось загрузить тарифы.' : 'Тарифов не найдено.'}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="border-b border-slate-100 hover:bg-slate-50">
                  <td className="px-3 py-2">{row.name}</td>
                  <td className="px-3 py-2 text-right">{formatRub(row.amount)}</td>
                  <td className="px-3 py-2">{formatDateRu(row.validFrom)}</td>
                  <td className="px-3 py-2">{row.validTo ? formatDateRu(row.validTo) : '—'}</td>
                  <td className="px-3 py-2">
                    {row.isDefault
                      ? 'Общий (дефолтный)'
                      : row.studentId
                        ? (row.studentName ?? 'Индивидуальный')
                        : 'Общий'}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        row.status === 'ACTIVE'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {row.status === 'ACTIVE' ? 'Действует' : 'Закрыт'}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      className="text-slate-500 hover:text-slate-800"
                      title="Создать новую версию тарифа"
                      onClick={() => setEditRecord(row)}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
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

      <TariffDialog
        open={createOpen}
        record={null}
        onClose={() => setCreateOpen(false)}
        onSaved={async () => {
          setCreateOpen(false);
          await invalidate();
        }}
      />
      <TariffDialog
        open={Boolean(editRecord)}
        record={editRecord}
        onClose={() => setEditRecord(null)}
        onSaved={async () => {
          setEditRecord(null);
          await invalidate();
        }}
      />
    </div>
  );
}

/** Форма тарифа: создание и редактирование-версией (R-D-26). */
function TariffDialog({
  open,
  record,
  onClose,
  onSaved,
}: {
  open: boolean;
  record: TariffView | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [description, setDescription] = useState('');
  const [isDefault, setIsDefault] = useState(false);
  /** Индивидуальный тариф (ТЗ §9.2): только при создании, PATCH его не принимает. */
  const [studentId, setStudentId] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Синхронизация формы при открытии (создание vs новая версия)
  const [initializedFor, setInitializedFor] = useState<string | null>(null);
  const initKey = open ? (record?.id ?? 'new') : null;
  if (initKey && initializedFor !== initKey) {
    setInitializedFor(initKey);
    setName(record?.name ?? '');
    setAmount(record?.amount ?? '');
    setValidFrom(record?.validFrom ?? '');
    setValidTo(record?.validTo ?? '');
    setDescription(record?.description ?? '');
    setIsDefault(record?.isDefault ?? false);
    setStudentId(record?.studentId ?? '');
    setStudentSearch('');
    setError('');
    setBusy(false);
  }

  const studentsQuery = useQuery({
    queryKey: ['tariffs', 'dialog-students', studentSearch],
    queryFn: () =>
      fetchStudents({
        status: 'ACTIVE',
        search: studentSearch,
        limit: 50,
        sort: 'lastName:asc',
      }),
    enabled: open && !record,
  });

  const canSubmit = Boolean(name && amount && validFrom && !busy);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      if (record) {
        // PATCH: новая версия, старая закрывается на сервере
        await updateTariff(record.id, {
          ...(name !== record.name ? { name } : {}),
          ...(amount !== record.amount ? { amount } : {}),
          ...(validFrom !== record.validFrom ? { validFrom } : {}),
          validTo: validTo || null,
          ...(description !== (record.description ?? '') ? { description } : {}),
        });
      } else {
        await createTariff({
          name,
          amount,
          validFrom,
          validTo: validTo || null,
          description: description || null,
          // Дефолтный тариф — только общий (ck_tariff_default_global)
          isDefault: studentId ? false : isDefault,
          studentId: studentId || null,
        });
      }
      onSaved();
    } catch (e) {
      setError(
        e instanceof ApiError
          ? e.message
          : record
            ? 'Не удалось создать новую версию тарифа.'
            : 'Не удалось создать тариф.',
      );
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={record ? 'Новая версия тарифа' : 'Создание тарифа'}
      description={
        record
          ? 'Старая версия закрывается; прошлые начисления не пересчитываются (ТЗ §9.1).'
          : 'Изменение тарифа не переписывает созданные начисления — в них остаётся снимок.'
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
            {busy ? 'Выполняется…' : record ? 'Создать версию' : 'Создать'}
          </Button>
        </>
      }
    >
      <Field label="Название" htmlFor="tar-name">
        <input
          id="tar-name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Общежитие, комната 3-местная"
          className={inputClass}
        />
      </Field>
      <Field label="Сумма, ₽ в месяц" htmlFor="tar-amount">
        <input
          id="tar-amount"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="3000.00"
          inputMode="decimal"
          className={inputClass}
        />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Действует с" htmlFor="tar-from">
          <input
            id="tar-from"
            type="date"
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
            className={inputClass}
          />
        </Field>
        <Field label="Действует по (пусто — бессрочно)" htmlFor="tar-to">
          <input
            id="tar-to"
            type="date"
            value={validTo}
            onChange={(e) => setValidTo(e.target.value)}
            className={inputClass}
          />
        </Field>
      </div>
      <Field label="Описание (необязательно)" htmlFor="tar-desc">
        <input
          id="tar-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className={inputClass}
        />
      </Field>
      {!record && (
        <>
          <Field
            label="Индивидуальный тариф для студента (необязательно)"
            htmlFor="tar-student-search"
          >
            <input
              id="tar-student-search"
              value={studentSearch}
              onChange={(e) => setStudentSearch(e.target.value)}
              placeholder="Поиск по фамилии…"
              className={inputClass}
            />
            <select
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              className={`${inputClass} mt-2`}
              aria-label="Студент индивидуального тарифа"
            >
              <option value="">Общий тариф (для всех студентов)</option>
              {(studentsQuery.data?.data ?? []).map((student) => (
                <option key={student.id} value={student.id}>
                  {[student.lastName, student.firstName, student.middleName]
                    .filter(Boolean)
                    .join(' ')}
                </option>
              ))}
            </select>
            {studentsQuery.isError && (
              <span className="mt-1 block text-xs text-red-600">
                Не удалось загрузить список студентов.
              </span>
            )}
          </Field>
          {!studentId && (
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={isDefault}
                onChange={(e) => setIsDefault(e.target.checked)}
              />
              Дефолтный общий тариф (только один активный)
            </label>
          )}
        </>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
    </Modal>
  );
}
