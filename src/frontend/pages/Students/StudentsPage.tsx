import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
  type SortingState,
} from '@tanstack/react-table';
import { ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fetchStudents } from '@/services/students';
import { ApiError } from '@/services/auth';
import type { StudentListItem } from '@shared/types/students';
import { StudentFormDialog } from './StudentFormDialog';
import { fullName } from './format';

const columnHelper = createColumnHelper<StudentListItem>();

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Активен',
  ARCHIVED: 'В архиве',
};

function StatusBadge({ status }: { status: string }) {
  const style =
    status === 'ARCHIVED'
      ? 'bg-slate-100 text-slate-600'
      : 'bg-emerald-100 text-emerald-800';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

/**
 * Список студентов (ТЗ §6.1–6.2): серверные поиск/фильтры/сортировка/пагинация,
 * TanStack Table. Пустые состояния — без фиктивных данных (уточнение к Э4).
 */
export function StudentsPage() {
  const navigate = useNavigate();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [living, setLiving] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(20);
  const [sorting, setSorting] = useState<SortingState>([{ id: 'lastName', desc: false }]);
  const [formOpen, setFormOpen] = useState(false);

  // Дебаунс поиска (300 мс)
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Смена фильтров — на первую страницу
  useEffect(() => {
    setPage(0);
  }, [search, status, living, pageSize]);

  const sort = useMemo(() => {
    const first = sorting[0];
    if (!first) return undefined;
    return `${first.id}:${first.desc ? 'desc' : 'asc'}`;
  }, [sorting]);

  const params = useMemo(
    () => ({ page: page + 1, limit: pageSize, search, status, living, sort }),
    [page, pageSize, search, status, living, sort],
  );

  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['students', params],
    queryFn: () => fetchStudents(params),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  const columns = useMemo(
    () => [
      columnHelper.accessor((row) => fullName(row.lastName, row.firstName, row.middleName), {
        id: 'lastName',
        header: 'ФИО',
        cell: (info) => info.getValue(),
      }),
      columnHelper.accessor((row) => row.studentGroup ?? '—', {
        id: 'studentGroup',
        header: 'Группа',
      }),
      columnHelper.accessor((row) => row.phone ?? '—', {
        id: 'phone',
        header: 'Телефон',
        enableSorting: false,
      }),
      columnHelper.accessor(
        (row) =>
          row.currentRoom
            ? `${row.currentRoom.buildingName}, комн. ${row.currentRoom.roomNumber}`
            : '—',
        {
          id: 'room',
          header: 'Комната',
          enableSorting: false,
        },
      ),
      columnHelper.accessor((row) => row.birthDate ?? '—', {
        id: 'birthDate',
        header: 'Дата рождения',
        cell: (info) => (info.getValue() === '—' ? '—' : formatDateRu(info.getValue())),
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
        cell: (info) => (
          <button
            type="button"
            className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
            onClick={(e) => {
              e.stopPropagation();
              navigate(`/students/${info.row.original.id}`);
            }}
          >
            Открыть
          </button>
        ),
      }),
    ],
    [navigate],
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
          <h1 className="text-xl font-semibold text-slate-900">Студенты</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Карточки, поиск, фильтры, архив и документы (Этап 4)
          </p>
        </div>
        <Button onClick={() => setFormOpen(true)}>
          <Plus className="h-4 w-4" />
          Добавить студента
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Поиск: ФИО, группа, телефон, документ, номер комнаты…"
            className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </div>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          aria-label="Фильтр по статусу"
        >
          <option value="">Все статусы</option>
          <option value="ACTIVE">Активные</option>
          <option value="ARCHIVED">В архиве</option>
        </select>
        <select
          value={living}
          onChange={(e) => setLiving(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          aria-label="Фильтр по проживанию"
        >
          <option value="">Все</option>
          <option value="current">Проживающие</option>
          <option value="none">Без проживания</option>
        </select>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {error ? (
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <p className="text-sm text-red-600">
              {error instanceof ApiError ? error.message : 'Не удалось загрузить студентов.'}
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
            <p className="text-sm font-medium text-slate-700">Студенты не найдены</p>
            <p className="mt-1 text-sm text-slate-500">
              {search || status || living
                ? 'Измените поисковый запрос или фильтры.'
                : 'Добавьте первого студента кнопкой «Добавить студента».'}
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
                          sortable
                            ? header.column.getToggleSortingHandler()
                            : undefined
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
                  className="cursor-pointer border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50"
                  onClick={() => navigate(`/students/${row.original.id}`)}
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

      <StudentFormDialog
        open={formOpen}
        mode="create"
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          setFormOpen(false);
          void refetch();
        }}
      />
    </div>
  );
}

/** Локальный формат даты для колонки (YYYY-MM-DD → DD.MM.YYYY). */
function formatDateRu(isoDate: string): string {
  const [y, m, d] = isoDate.split('-');
  if (!y || !m || !d) return isoDate;
  return `${d}.${m}.${y}`;
}
