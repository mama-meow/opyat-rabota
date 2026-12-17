import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Pencil, Plus } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  createFloor,
  createRoom,
  fetchBuilding,
  fetchBuildingOccupancy,
  fetchFloors,
  updateBuilding,
  updateFloor,
  type BuildingPayload,
  type FloorPayload,
  type RoomPayload,
} from '@/services/structures';
import { ROLE_ADMIN } from '@shared/constants/roles';
import type { FloorView } from '@shared/types/structures';
import { OccupancyMap } from './OccupancyMap';
import { EntityFormDialog } from './EntityFormDialog';
import {
  buildingFields,
  buildingSchema,
  emptyBuildingForm,
  emptyFloorForm,
  emptyRoomForm,
  floorFields,
  floorSchema,
  roomFields,
  roomSchema,
} from './schemas';

/**
 * Страница корпуса (ТЗ §7.2/§7.5): интерактивная карта занятости
 * (линейная визуализация этажей → комнат) + управление этажами и комнатами.
 * Мутации — только ADMIN (R-D-49); COMMANDANT — просмотр.
 */
export function BuildingPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === ROLE_ADMIN;

  const [buildingEditOpen, setBuildingEditOpen] = useState(false);
  const [floorDialogOpen, setFloorDialogOpen] = useState(false);
  const [editingFloor, setEditingFloor] = useState<FloorView | null>(null);
  const [roomCreateFloorId, setRoomCreateFloorId] = useState<string | null>(null);

  const buildingQuery = useQuery({
    queryKey: ['building', id],
    queryFn: () => fetchBuilding(id),
    enabled: Boolean(id),
  });

  const occupancyQuery = useQuery({
    queryKey: ['building', id, 'occupancy'],
    queryFn: () => fetchBuildingOccupancy(id),
    enabled: Boolean(id),
    refetchOnWindowFocus: true,
  });

  const floorsQuery = useQuery({
    queryKey: ['floors', id],
    queryFn: () => fetchFloors(id),
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
  });

  const building = buildingQuery.data;
  const floors = floorsQuery.data?.data ?? [];
  const occupancyFloors = occupancyQuery.data?.floors ?? [];

  const buildingDefaults = useMemo(() => {
    if (!building) return emptyBuildingForm();
    return {
      name: building.name,
      address: building.address ?? '',
      status: building.status,
      description: building.description ?? '',
    };
  }, [building]);

  const floorDefaults = useMemo(() => {
    if (!editingFloor) return emptyFloorForm();
    return {
      floorNumber: String(editingFloor.floorNumber),
      name: editingFloor.name ?? '',
      description: editingFloor.description ?? '',
    };
  }, [editingFloor]);

  // Стабильная ссылка: сброс формы диалога — только при смене open/defaults.
  const roomDefaults = useMemo(() => emptyRoomForm(), []);

  const handleBuildingSubmit = async (values: Record<string, string>) => {
    const payload: BuildingPayload = {
      name: values.name.trim(),
      address: values.address.trim() || null,
      status: values.status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE',
      description: values.description.trim() || null,
    };
    await updateBuilding(id, payload);
    setBuildingEditOpen(false);
    await queryClient.invalidateQueries({ queryKey: ['building', id] });
    await queryClient.invalidateQueries({ queryKey: ['dormitory'] });
    await queryClient.invalidateQueries({ queryKey: ['buildings'] });
  };

  const handleFloorSubmit = async (values: Record<string, string>) => {
    const payload: FloorPayload = {
      floorNumber: Number(values.floorNumber),
      name: values.name.trim() || null,
      description: values.description.trim() || null,
    };
    if (editingFloor) {
      await updateFloor(editingFloor.id, payload);
    } else {
      await createFloor({ ...payload, buildingId: id });
    }
    setFloorDialogOpen(false);
    setEditingFloor(null);
    await queryClient.invalidateQueries({ queryKey: ['floors', id] });
    await queryClient.invalidateQueries({ queryKey: ['building', id, 'occupancy'] });
  };

  const handleRoomSubmit = async (values: Record<string, string>) => {
    const payload: RoomPayload = {
      floorId: roomCreateFloorId as string,
      number: values.number.trim(),
      capacity: Number(values.capacity),
      roomType: values.roomType.trim() || null,
      condition: values.condition as RoomPayload['condition'],
      description: values.description.trim() || null,
    };
    await createRoom(payload);
    setRoomCreateFloorId(null);
    await queryClient.invalidateQueries({ queryKey: ['building', id, 'occupancy'] });
    await queryClient.invalidateQueries({ queryKey: ['rooms'] });
    await queryClient.invalidateQueries({ queryKey: ['floors', id] });
  };

  if (buildingQuery.isLoading) {
    return <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>;
  }

  if (buildingQuery.isError || !building) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-red-600">
          {buildingQuery.error instanceof ApiError
            ? buildingQuery.error.message
            : 'Не удалось загрузить корпус.'}
        </p>
        <Link to="/rooms" className="text-sm font-medium text-slate-700 underline-offset-2 hover:underline">
          ← К общежитиям
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Link
        to={`/rooms/dormitories/${building.dormitoryId}`}
        className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" />
        К общежитию
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Корпус {building.name}</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            {building.address ?? 'Адрес не указан'} · этажей: {building.floorCount} ·{' '}
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                building.status === 'ACTIVE'
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {building.status === 'ACTIVE' ? 'Активный' : 'Неактивный'}
            </span>
          </p>
        </div>
        {isAdmin && (
          <Button onClick={() => setBuildingEditOpen(true)}>
            <Pencil className="h-4 w-4" />
            Изменить корпус
          </Button>
        )}
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            Карта занятости (§7.5 ТЗ)
          </h2>
          <Button
            className="h-8 bg-slate-100 px-3 text-xs text-slate-700 hover:bg-slate-200"
            onClick={() => void occupancyQuery.refetch()}
            disabled={occupancyQuery.isFetching}
          >
            {occupancyQuery.isFetching ? 'Обновление…' : 'Обновить'}
          </Button>
        </div>
        {occupancyQuery.isLoading ? (
          <div className="py-8 text-center text-sm text-slate-500">Загрузка карты…</div>
        ) : occupancyQuery.isError ? (
          <div className="py-8 text-center text-sm text-red-600">
            {occupancyQuery.error instanceof ApiError
              ? occupancyQuery.error.message
              : 'Не удалось загрузить карту занятости.'}
          </div>
        ) : (
          <OccupancyMap
            floors={occupancyFloors}
            isAdmin={isAdmin}
            onAddRoom={(floorId) => setRoomCreateFloorId(floorId)}
          />
        )}
      </section>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">Этажи</h2>
          {isAdmin && (
            <Button
              className="h-8 px-3 text-xs"
              onClick={() => {
                setEditingFloor(null);
                setFloorDialogOpen(true);
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              Добавить этаж
            </Button>
          )}
        </div>
        {floorsQuery.isLoading ? (
          <div className="px-4 py-8 text-center text-sm text-slate-500">Загрузка…</div>
        ) : floors.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium text-slate-700">Этажей нет</p>
            <p className="mt-1 text-sm text-slate-500">
              {isAdmin ? 'Добавьте этаж, затем комнаты.' : 'Структура ещё не создана.'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  №
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Название
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Описание
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Комнат
                </th>
                <th className="px-4 py-2.5 text-right text-xs font-semibold uppercase tracking-wide text-slate-500">
                  {isAdmin ? 'Действия' : ''}
                </th>
              </tr>
            </thead>
            <tbody>
              {floors.map((floor) => {
                const roomCount =
                  occupancyFloors.find((f) => f.id === floor.id)?.rooms.length ?? 0;
                return (
                  <tr key={floor.id} className="border-b border-slate-100 last:border-b-0">
                    <td className="px-4 py-2.5 font-medium text-slate-900">{floor.floorNumber}</td>
                    <td className="px-4 py-2.5 text-slate-700">{floor.name ?? '—'}</td>
                    <td className="max-w-64 truncate px-4 py-2.5 text-slate-500">
                      {floor.description ?? '—'}
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">{roomCount}</td>
                    <td className="px-4 py-2.5 text-right">
                      {isAdmin && (
                        <span className="inline-flex items-center gap-3">
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                            onClick={() => {
                              setEditingFloor(floor);
                              setFloorDialogOpen(true);
                            }}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Изменить
                          </button>
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 text-sm font-medium text-slate-700 underline-offset-2 hover:underline"
                            onClick={() => setRoomCreateFloorId(floor.id)}
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Комната
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <EntityFormDialog
        open={buildingEditOpen && Boolean(building)}
        title="Редактирование корпуса"
        fields={buildingFields}
        defaults={buildingDefaults}
        schema={buildingSchema}
        onSubmit={handleBuildingSubmit}
        onClose={() => setBuildingEditOpen(false)}
      />

      <EntityFormDialog
        open={floorDialogOpen}
        title={editingFloor ? 'Редактирование этажа' : 'Новый этаж'}
        fields={floorFields}
        defaults={floorDefaults}
        schema={floorSchema}
        submitLabel={editingFloor ? 'Сохранить' : 'Добавить'}
        onSubmit={handleFloorSubmit}
        onClose={() => {
          setFloorDialogOpen(false);
          setEditingFloor(null);
        }}
      />

      <EntityFormDialog
        open={Boolean(roomCreateFloorId)}
        title="Новая комната"
        fields={roomFields}
        defaults={roomDefaults}
        schema={roomSchema}
        submitLabel="Добавить"
        onSubmit={handleRoomSubmit}
        onClose={() => setRoomCreateFloorId(null)}
      />
    </div>
  );
}
