import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  cancelAccommodation,
  fetchAccommodations,
} from '@/services/accommodations';
import type { AccommodationView } from '@shared/types/accommodations';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '../Students/ConfirmDialog';
import { CheckInDialog } from './CheckInDialog';
import { CheckoutDialog } from './CheckoutDialog';
import { RelocateDialog } from './RelocateDialog';
import { formatDateRu } from './format';

const columnHelper = createColumnHelper<AccommodationView>();

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Проживает',
  COMPLETED: 'Выселен',
  CANCELLED: 'Отменено',
};

function StatusBadge({ status }: { status: string }) {
  const style =
    status === 'ACTIVE'
      ? 'bg-emerald-100 text-emerald-800'
      : status === 'CANCELLED'
        ? 'bg-slate-100 text-slate-600'
        : 'bg-amber-100 text-amber-800';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

/**
 * Заселение/выселение/переселение (ТЗ §8, этап Э6): история проживаний
 * с фильтрами и операциями. Права: заселение/выселение/переселение —
 * ADMIN + COMMANDANT, отмена — только ADMIN (R-D-45/R-D-54).
 */
export function AccommodationsPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [status, setStatus] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [sorting, setSorting] = useState<SortingState>([{ id: 'checkInDate', desc: true }]);

  const [checkInOpen, setCheckInOpen] = useState(false);
  const [checkoutRecord, setCheckoutRecord] = useState<AccommodationView | null>(null);
  const [relocateRecord, setRelocateRecord] = useState<AccommodationView | null>(null);
  const [cancelRecord, setCancelRecord] = useState<AccommodationView | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    setPage(0);
  }, [status, dateFrom, dateTo, pageSize]);

  const sort = useMemo(() => {
    const first = sorting[0];
    if (!first) return undefined;
    return `${first.id}:${first.desc ? 'desc' : 'asc'}`;
  }, [sorting]);

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, status, dateFrom, dateTo, sort }),
    [page, pageSize, status, dateFrom, dateTo, sort],
  );

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['accommodations', params],
    queryFn: () => fetchAccommodations(params),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  /** Инвалидация всего, что зависит от проживаний (карта занятости — префикс ['building']). */
  async function invalidateRelated() {
    for (const key of [
      ['accommodations'],
      ['students'],
      ['student'],
      ['rooms'],
      ['room'],
      ['building'],
    ]) {
      await queryClient.invalidateQueries({ queryKey: key });
    }
    await refetch();
  }

  async function confirmCancel() {
    if (!cancelRecord) return;
    setCancelBusy(true);
    setActionError('');
    try {
      await cancelAccommodation(cancelRecord.id);
      setCancelRecord(null);
      await invalidateRelated();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : 'Не удалось отменить заселение.');
    } finally {
      setCancelBusy(false);
    }
  }

  const columns = useMemo(
    () => [
      columnHelper.accessor('fullName', {
        id: 'fullName',
        header: 'Студент',
        // Сортировка по ФИО не в whitelist GET /accommodations (только даты/статус)
        enableSorting: false,
      }),
      columnHelper.accessor(
        (row) => `${row.buildingName}, комн. ${row.roomNumber}`,
        {
          id: 'room',
          header: 'Комната',
          enableSorting: false,
        },
      ),
      columnHelper.accessor('checkInDate', {
        id: 'checkInDate',
        header: 'Заселение',
        cell: (info) => formatDateRu(info.getValue()),
      }),
      columnHelper.accessor((row) => row.checkOutDate ?? '—', {
        id: 'checkOutDate',
        header: 'Выселение',
        cell: (info) => (info.getValue() === '—' ? '—' : formatDateRu(info.getValue() as string)),
      }),
      columnHelper.accessor('status', {
        id: 'status',
        header: 'Статус',
        cell: (info) => <StatusBadge status={info.getValue()} />,
      }),
      columnHelper.display({
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: (info) => {
          const row = info.row.original;
          if (row.status !== 'ACTIVE') return <span className="text-slate-400">—</span>;
          return (
            <span className="flex flex-wrap gap-3">
              <button
                type="button"
                className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  setActionError('');
                  setCheckoutRecord(row);
                }}
              >
                Выселить
              </button>
              <button
                type="button"
                className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                onClick={(e) => {
                  e.stopPropagation();
                  setActionError('');
                  setRelocateRecord(row);
                }}
              >
                Переселить
              </button>
              {isAdmin && (
                <button
                  type="button"
                  className="text-sm font-medium text-red-600 underline-offset-2 hover:underline"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActionError('');
                    setCancelRecord(row);
                  }}
                >
                  Отменить
                </button>
              )}
            </span>
          );
        },
      }),
    ],
    [isAdmin],
  );

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, pagination: { pageIndex: page, pageSize } },
    pageCount,
    manualSorting: true,
    manualPagination: true,
    getCoreRowModel: getCoreRowModel(),
    onSortingChange: setSorting,
    onPaginationChange: (updater) => {
      const next = typeof updater === 'function' ? updater({ pageIndex: page, pageSize }) : updater;
      setPage(next.pageIndex);
      setPageSize(next.pageSize);
    },
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Заселение</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Заселение, выселение и переселение — история проживаний (Этап 6)
          </p>
        </div>
        <Button onClick={() => { setActionError(''); setCheckInOpen(true); }}>
          <Plus className="h-4 w-4" />
          Заселить
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          aria-label="Фильтр по статусу"
        >
          <option value="">Все статусы</option>
          <option value="ACTIVE">Проживают</option>
          <option value="COMPLETED">Выселены</option>
          <option value="CANCELLED">Отменено</option>
        </select>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Заселён с
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          по
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </label>
      </div>

      {actionError && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {actionError}
        </p>
      )}

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {error ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-sm text-red-600">
              {error instanceof ApiError ? error.message : 'Не удалось загрузить проживания.'}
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
            <p className="text-sm font-medium text-slate-700">Проживания не найдены</p>
            <p className="mt-1 text-sm text-slate-500">
              {status || dateFrom || dateTo
                ? 'Измените фильтры.'
                : 'Нажмите «Заселить», чтобы заселить первого студента.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id} className="border-b border-slate-200 bg-slate-50">
                  {headerGroup.headers.map((header) => {
                    const sortable = header.column.getCanSort();
                    const sorted = header.column.getIsSorted();
                    return (
                      <th
                        key={header.id}
                        className={`px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500 ${
                          sortable ? 'cursor-pointer select-none hover:text-slate-800' : ''
                        }`}
                        onClick={
                          sortable ? header.column.getToggleSortingHandler() : undefined
                        }
                      >
                        <span className="inline-flex items-center gap-1">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : sortable ? '↕' : ''}
                        </span>
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50"
                >
                  {row.getVisibleCells().map((cell) => (
                    <td key={cell.id} className="px-4 py-2.5 text-slate-700">
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </td>
                  ))}
                </tr>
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

      <CheckInDialog
        open={checkInOpen}
        onClose={() => setCheckInOpen(false)}
        onSaved={() => {
          setCheckInOpen(false);
          void invalidateRelated();
        }}
      />
      <CheckoutDialog
        open={checkoutRecord !== null}
        record={checkoutRecord}
        onClose={() => setCheckoutRecord(null)}
        onSaved={() => {
          setCheckoutRecord(null);
          void invalidateRelated();
        }}
      />
      <RelocateDialog
        open={relocateRecord !== null}
        record={relocateRecord}
        onClose={() => setRelocateRecord(null)}
        onSaved={() => {
          setRelocateRecord(null);
          void invalidateRelated();
        }}
      />
      <ConfirmDialog
        open={cancelRecord !== null}
        title="Отмена заселения"
        message={
          cancelRecord
            ? `Отменить активное заселение: ${cancelRecord.fullName}, комн. ${cancelRecord.roomNumber}, заселён(а) ${formatDateRu(cancelRecord.checkInDate)}?\nЗапись останется в истории со статусом «Отменено» и не будет участвовать в подсчёте занятости.`
            : ''
        }
        confirmLabel="Отменить заселение"
        danger
        busy={cancelBusy}
        onConfirm={() => void confirmCancel()}
        onCancel={() => setCancelRecord(null)}
      />
    </div>
  );
}
