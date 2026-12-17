import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { ArrowLeft, ChevronRight, Pencil, Plus } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  createBuilding,
  fetchBuilding,
  fetchDormitoryCard,
  updateBuilding,
  updateDormitory,
  type BuildingPayload,
  type DormitoryPayload,
} from '@/services/structures';
import { ROLE_ADMIN } from '@shared/constants/roles';
import { EntityFormDialog } from './EntityFormDialog';
import {
  buildingFields,
  buildingSchema,
  dormitoryFields,
  dormitorySchema,
  emptyBuildingForm,
} from './schemas';

const STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Активный',
  INACTIVE: 'Неактивный',
};

function StatusBadge({ status }: { status: string }) {
  const style =
    status === 'ACTIVE' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600';
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style}`}>
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}

/**
 * Карточка общежития (ТЗ §7.1): данные + корпуса с количеством этажей
 * (R-D-32 — выводится из Floor, не хранится). CRUD корпусов — ADMIN (R-D-49).
 */
export function DormitoryCardPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === ROLE_ADMIN;

  const [createOpen, setCreateOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [dormitoryDialogOpen, setDormitoryDialogOpen] = useState(false);

  const cardQuery = useQuery({
    queryKey: ['dormitory', id],
    queryFn: () => fetchDormitoryCard(id),
    enabled: Boolean(id),
  });

  // Полные данные корпуса для редактирования (список содержит только часть полей).
  const editingQuery = useQuery({
    queryKey: ['building', editingId],
    queryFn: () => fetchBuilding(editingId as string),
    enabled: Boolean(editingId),
  });
  const editing = editingQuery.data ?? null;
  const dialogOpen = createOpen || Boolean(editingId && editing);

  const card = cardQuery.data;

  const defaults = useMemo(() => {
    if (!editing) return emptyBuildingForm();
    return {
      name: editing.name,
      address: editing.address ?? '',
      status: editing.status,
      description: editing.description ?? '',
    };
  }, [editing]);

  const handleSubmit = async (values: Record<string, string>) => {
    const payload: BuildingPayload = {
      name: values.name.trim(),
      address: values.address.trim() || null,
      status: values.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      description: values.description.trim() || null,
    };
    if (editing) {
      await updateBuilding(editing.id, payload);
    } else {
      await createBuilding({ ...payload, dormitoryId: id });
    }
    setCreateOpen(false);
    setEditingId(null);
    await queryClient.invalidateQueries({ queryKey: ['dormitory', id] });
    await queryClient.invalidateQueries({ queryKey: ['buildings'] });
    if (editing) {
      await queryClient.invalidateQueries({ queryKey: ['building', editing.id] });
    }
  };

  const dormitoryDefaults = useMemo(
    () =>
      card
        ? {
            name: card.name,
            address: card.address ?? '',
            description: card.description ?? '',
          }
        : { name: '', address: '', description: '' },
    [card],
  );

  const handleDormitorySubmit = async (values: Record<string, string>) => {
    const payload: DormitoryPayload = {
      name: values.name.trim(),
      address: values.address.trim() || null,
      description: values.description.trim() || null,
    };
    await updateDormitory(id, payload);
    setDormitoryDialogOpen(false);
    await queryClient.invalidateQueries({ queryKey: ['dormitory', id] });
    await queryClient.invalidateQueries({ queryKey: ['dormitories'] });
  };

  if (cardQuery.isLoading) {
    return <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>;
  }

  if (cardQuery.isError || !card) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-red-600">
          {cardQuery.error instanceof ApiError
            ? cardQuery.error.message
            : 'Не удалось загрузить общежитие.'}
        </p>
        <Link to="/rooms" className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline">
          ← К списку общежитий
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Link
        to="/rooms"
        className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" />
        Общежития
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">{card.name}</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            {card.address ?? 'Адрес не указан'} · корпусов: {card.buildings.length}
          </p>
        </div>
        {isAdmin && (
          <Button onClick={() => setDormitoryDialogOpen(true)}>
            <Pencil className="h-4 w-4" />
            Изменить общежитие
          </Button>
        )}
      </div>

      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Сведения</h2>
        <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
          <div className="flex gap-2">
            <dt className="w-40 shrink-0 text-slate-500">Название</dt>
            <dd className="text-slate-800">{card.name}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-40 shrink-0 text-slate-500">Адрес</dt>
            <dd className="text-slate-800">{card.address ?? '—'}</dd>
          </div>
          <div className="flex gap-2 sm:col-span-2">
            <dt className="w-40 shrink-0 text-slate-500">Описание</dt>
            <dd className="text-slate-800">{card.description ?? '—'}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-40 shrink-0 text-slate-500">Создано</dt>
            <dd className="text-slate-800">{new Date(card.createdAt).toLocaleString('ru-RU')}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-40 shrink-0 text-slate-500">Изменено</dt>
            <dd className="text-slate-800">{new Date(card.updatedAt).toLocaleString('ru-RU')}</dd>
          </div>
        </dl>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Корпуса</h2>
          {isAdmin && (
            <Button
              className="h-8 px-3 text-xs"
              onClick={() => {
                setEditingId(null);
                setCreateOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Добавить корпус
            </Button>
          )}
        </div>
        {card.buildings.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium text-slate-700">Корпусов нет</p>
            <p className="mt-1 text-sm text-slate-500">
              {isAdmin
                ? 'Добавьте корпус, затем этажи и комнаты.'
                : 'Корпуса ещё не созданы администратором.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Корпус
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Статус
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Этажей
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {isAdmin ? 'Действия' : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {card.buildings.map((building) => (
                <tr
                  key={building.id}
                  className="cursor-pointer border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50"
                  onClick={() => navigate(`/rooms/buildings/${building.id}`)}
                >
                  <td className="px-4 py-2.5 font-medium text-slate-900">{building.name}</td>
                  <td className="px-4 py-2.5">
                    <StatusBadge status={building.status} />
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">{building.floorCount}</td>
                  <td className="px-4 py-2.5 text-right">
                    <span
                      className="inline-flex items-center gap-3"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {isAdmin && (
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                          onClick={() => setEditingId(building.id)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Изменить
                        </button>
                      )}
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                        onClick={() => navigate(`/rooms/buildings/${building.id}`)}
                      >
                        Карта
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

      <EntityFormDialog
        open={dormitoryDialogOpen && Boolean(card)}
        title="Редактирование общежития"
        fields={dormitoryFields}
        defaults={dormitoryDefaults}
        schema={dormitorySchema}
        onSubmit={handleDormitorySubmit}
        onClose={() => setDormitoryDialogOpen(false)}
      />

      <EntityFormDialog
        open={dialogOpen}
        title={editing ? 'Редактирование корпуса' : 'Новый корпус'}
        fields={buildingFields}
        defaults={defaults}
        schema={buildingSchema}
        submitLabel={editing ? 'Сохранить' : 'Добавить'}
        onSubmit={handleSubmit}
        onClose={() => {
          setCreateOpen(false);
          setEditingId(null);
        }}
      />
    </div>
  );
}
