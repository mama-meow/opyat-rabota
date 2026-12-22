import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Pencil, Plus, Search } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  createDormitory,
  fetchDormitories,
  updateDormitory,
  type DormitoryPayload,
} from '@/services/structures';
import { ROLE_ADMIN } from '@shared/constants/roles';
import type { DormitoryView } from '@shared/types/structures';
import { EntityFormDialog } from './EntityFormDialog';
import {
  dormitoryFields,
  dormitorySchema,
  emptyDormitoryForm,
} from './schemas';

/**
 * Список общежитий (ТЗ §7.1, API §16.4): отправная точка иерархии
 * «общежитие → корпус → этаж → комната». Полный CRUD — только ADMIN
 * (R-D-49); COMMANDANT — только просмотр.
 */
export function StructuresPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === ROLE_ADMIN;

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<DormitoryView | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(0);
  }, [search]);

  const params = useMemo(() => ({ search, page: page + 1, limit: 20 }), [search, page]);

  const { data, isLoading, error } = useQuery({
    queryKey: ['dormitories', params],
    queryFn: () => fetchDormitories(params),
    placeholderData: keepPreviousData,
  });

  const rows = data?.data ?? [];
  const meta = data?.meta;
  const pageCount = meta?.totalPages ?? 0;

  const openCreate = () => {
    setEditing(null);
    setDialogOpen(true);
  };

  const openEdit = (dormitory: DormitoryView) => {
    setEditing(dormitory);
    setDialogOpen(true);
  };

  const handleSubmit = async (values: Record<string, string>) => {
    const payload: DormitoryPayload = {
      name: values.name.trim(),
      address: values.address.trim() || null,
      description: values.description.trim() || null,
    };
    if (editing) {
      await updateDormitory(editing.id, payload);
    } else {
      await createDormitory(payload);
    }
    setDialogOpen(false);
    await queryClient.invalidateQueries({ queryKey: ['dormitories'] });
  };

  const defaults = useMemo(() => {
    if (!editing) return emptyDormitoryForm();
    return {
      name: editing.name,
      address: editing.address ?? '',
      description: editing.description ?? '',
    };
  }, [editing]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Корпуса и комнаты</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Общежития → корпуса → этажи → комнаты, карта занятости и фото (Этап 5)
          </p>
        </div>
        {isAdmin && (
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" />
            Добавить общежитие
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Поиск по названию общежития…"
            className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {error ? (
          <div className="px-4 py-10 text-center text-sm text-red-600">
            {error instanceof ApiError ? error.message : 'Не удалось загрузить общежития.'}
          </div>
        ) : isLoading ? (
          <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-medium text-slate-700">Общежития не найдены</p>
            <p className="mt-1 text-sm text-slate-500">
              {search
                ? 'Измените поисковый запрос.'
                : isAdmin
                  ? 'Добавьте первое общежитие кнопкой «Добавить общежитие».'
                  : 'Общежития ещё не созданы администратором.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Название
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Адрес
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Описание
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {isAdmin ? 'Действия' : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((dormitory) => (
                <tr
                  key={dormitory.id}
                  className="cursor-pointer border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50"
                  onClick={() => navigate(`/rooms/dormitories/${dormitory.id}`)}
                >
                  <td className="px-4 py-2.5 font-medium text-slate-900">{dormitory.name}</td>
                  <td className="px-4 py-2.5 text-slate-700">{dormitory.address ?? '—'}</td>
                  <td className="max-w-64 truncate px-4 py-2.5 text-slate-500">
                    {dormitory.description ?? '—'}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    <span
                      className="inline-flex items-center gap-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isAdmin && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                          onClick={() => openEdit(dormitory)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Изменить
                        </button>
                      )}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                        onClick={() => navigate(`/rooms/dormitories/${dormitory.id}`)}
                      >
                        Открыть
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {data && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Всего общежитий: {meta?.total ?? 0} · Страница {meta?.page ?? 1} из{' '}
            {Math.max(pageCount, 1)}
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

      <EntityFormDialog
        open={dialogOpen}
        title={editing ? 'Редактирование общежития' : 'Новое общежитие'}
        fields={dormitoryFields}
        defaults={defaults}
        schema={dormitorySchema}
        submitLabel={editing ? 'Сохранить' : 'Добавить'}
        onSubmit={handleSubmit}
        onClose={() => setDialogOpen(false)}
      />
    </div>
  );
}
