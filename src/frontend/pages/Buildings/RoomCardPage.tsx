import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Pencil, Plus, Star, Trash2 } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  deleteRoomPhoto,
  fetchRoomCard,
  readRoomPhoto,
  ROOM_PHOTO_ACCEPT,
  setMainRoomPhoto,
  updateRoom,
  uploadRoomPhoto,
  validateRoomPhotoFile,
  type RoomPayload,
} from '@/services/structures';
import { ROLE_ADMIN } from '@shared/constants/roles';
import type { RoomCard, RoomPhotoView } from '@shared/types/structures';
import { ConfirmDialog } from '../Students/ConfirmDialog';
import { EntityFormDialog } from './EntityFormDialog';
import { emptyRoomForm, roomFields, roomSchema } from './schemas';

const CONDITION_LABELS: Record<string, string> = {
  AVAILABLE: 'Доступна',
  MAINTENANCE: 'На ремонте',
  CLOSED: 'Закрыта',
};

const CONDITION_STYLES: Record<string, string> = {
  AVAILABLE: 'bg-emerald-100 text-emerald-800',
  MAINTENANCE: 'bg-amber-100 text-amber-800',
  CLOSED: 'bg-slate-200 text-slate-700',
};

const OCCUPANCY_LABELS: Record<string, string> = {
  AVAILABLE: 'Свободна',
  PARTIALLY_OCCUPIED: 'Частично занята',
  FULL: 'Занята',
};

const OCCUPANCY_STYLES: Record<string, string> = {
  AVAILABLE: 'bg-emerald-100 text-emerald-800',
  PARTIALLY_OCCUPIED: 'bg-amber-100 text-amber-800',
  FULL: 'bg-red-100 text-red-700',
};

/** Превью фото: чтение файла через IPC files.read (R-D-42). */
function PhotoItem({
  photo,
  isAdmin,
  onSetMain,
  onDelete,
}: {
  photo: RoomPhotoView;
  isAdmin: boolean;
  onSetMain: (photo: RoomPhotoView) => void;
  onDelete: (photo: RoomPhotoView) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    readRoomPhoto(photo.filePath)
      .then((result) => {
        if (cancelled) return;
        if (result) setSrc(result.dataUrl);
        else setFailed(true);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [photo.filePath]);

  return (
    <figure
      className={`relative w-44 overflow-hidden rounded-lg border ${
        photo.isMain ? 'border-slate-900 ring-1 ring-slate-900' : 'border-slate-200'
      } bg-slate-50`}
    >
      <div className="flex h-32 items-center justify-center overflow-hidden bg-slate-100">
        {src ? (
          <img src={src} alt={photo.originalFileName ?? 'Фото комнаты'} className="h-full w-full object-cover" />
        ) : (
          <span className="text-xs text-slate-400">{failed ? 'Не удалось прочитать' : 'Загрузка…'}</span>
        )}
      </div>
      <figcaption className="space-y-1 p-2">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-xs text-slate-600" title={photo.originalFileName ?? ''}>
            {photo.originalFileName ?? 'фото'}
          </span>
          {photo.isMain && (
            <span className="shrink-0 rounded-full bg-slate-900 px-1.5 py-0.5 text-[10px] font-medium text-white">
              главное
            </span>
          )}
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            {!photo.isMain && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 underline-offset-2 hover:underline"
                onClick={() => onSetMain(photo)}
              >
                <Star className="h-3 w-3" />
                Главное
              </button>
            )}
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs font-medium text-red-600 underline-offset-2 hover:underline"
              onClick={() => onDelete(photo)}
            >
              <Trash2 className="h-3 w-3" />
              Удалить
            </button>
          </div>
        )}
      </figcaption>
    </figure>
  );
}

/**
 * Карточка комнаты (ТЗ §7.4): данные, вычисленная занятость, проживающие,
 * фотографии (загрузка/главное/удаление — ADMIN, R-D-49/50) и история
 * заселений (пусто до Э6 — реальное состояние данных).
 */
export function RoomCardPage() {
  const { id = '' } = useParams();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === ROLE_ADMIN;

  const [editOpen, setEditOpen] = useState(false);
  const [deletePhoto, setDeletePhoto] = useState<RoomPhotoView | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const cardQuery = useQuery({
    queryKey: ['room', id],
    queryFn: () => fetchRoomCard(id),
    enabled: Boolean(id),
  });

  const card = cardQuery.data;

  const editDefaults = useMemo(() => {
    if (!card) return emptyRoomForm();
    return {
      number: card.number,
      capacity: String(card.capacity),
      roomType: card.roomType ?? '',
      condition: card.condition,
      description: card.description ?? '',
    };
  }, [card]);

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['room', id] });
    await queryClient.invalidateQueries({ queryKey: ['building', card?.buildingId ?? '', 'occupancy'] });
    await queryClient.invalidateQueries({ queryKey: ['rooms'] });
  };

  const handleEditSubmit = async (values: Record<string, string>) => {
    const payload: RoomPayload = {
      number: values.number.trim(),
      capacity: Number(values.capacity),
      roomType: values.roomType.trim() || null,
      condition: values.condition as RoomPayload['condition'],
      description: values.description.trim() || null,
    };
    await updateRoom(id, payload);
    setEditOpen(false);
    await invalidate();
  };

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    // Проверка типа и размера при выборе файла (R-D-50) — до отправки.
    const validationError = validateRoomPhotoFile(file);
    if (validationError) {
      setActionError(validationError);
      return;
    }
    setUploadBusy(true);
    setActionError(null);
    try {
      // Первое фото комнаты становится главным автоматически.
      await uploadRoomPhoto(id, file, (card?.photos.length ?? 0) === 0);
      await invalidate();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : 'Не удалось загрузить фото.');
    } finally {
      setUploadBusy(false);
    }
  };

  const onSetMain = async (photo: RoomPhotoView) => {
    setActionError(null);
    try {
      await setMainRoomPhoto(id, photo.id);
      await invalidate();
    } catch (e) {
      setActionError(e instanceof ApiError ? e.message : 'Не удалось назначить главное фото.');
    }
  };

  const onDeletePhoto = async () => {
    if (!deletePhoto) return;
    setActionError(null);
    try {
      await deleteRoomPhoto(id, deletePhoto.id);
      setDeletePhoto(null);
      await invalidate();
    } catch (e) {
      setDeletePhoto(null);
      setActionError(e instanceof ApiError ? e.message : 'Не удалось удалить фото.');
    }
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
            : 'Не удалось загрузить комнату.'}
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
        to={`/rooms/buildings/${card.buildingId}`}
        className="inline-flex items-center gap-1 text-sm font-medium text-slate-600 underline-offset-2 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" />
        Карта корпуса «{card.buildingName}»
      </Link>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Комната {card.number}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-500">
            <span>
              Корпус {card.buildingName} · этаж {card.floorNumber}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${CONDITION_STYLES[card.condition]}`}
            >
              {CONDITION_LABELS[card.condition] ?? card.condition}
            </span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${OCCUPANCY_STYLES[card.occupancy]}`}
            >
              {OCCUPANCY_LABELS[card.occupancy] ?? card.occupancy} · {card.occupiedCount}/
              {card.capacity}
            </span>
          </div>
        </div>
        {isAdmin && (
          <Button onClick={() => setEditOpen(true)}>
            <Pencil className="h-4 w-4" />
            Изменить
          </Button>
        )}
      </div>

      {actionError && (
        <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{actionError}</p>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Сведения</h2>
          <dl className="mt-2 space-y-1.5 text-sm">
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Номер</dt>
              <dd className="text-slate-800">{card.number}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Вместимость</dt>
              <dd className="text-slate-800">{card.capacity}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Занято мест</dt>
              <dd className="text-slate-800">
                {card.occupiedCount} из {card.capacity} ({OCCUPANCY_LABELS[card.occupancy]})
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Тип комнаты</dt>
              <dd className="text-slate-800">{card.roomType ?? '—'}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Состояние</dt>
              <dd className="text-slate-800">{CONDITION_LABELS[card.condition]}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="w-40 shrink-0 text-slate-500">Описание</dt>
              <dd className="text-slate-800">{card.description ?? '—'}</dd>
            </div>
          </dl>
          <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-500">
            Занятость вычисляется по активным заселениям (ТЗ §7.4) и не редактируется;
            данные о проживании заполняются в разделе «Заселение».
          </p>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">
            Проживающие ({card.residents.length})
          </h2>
          {card.residents.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">В комнате никого не проживает.</p>
          ) : (
            <ul className="mt-2 divide-y divide-slate-100">
              {card.residents.map((resident) => (
                <li key={resident.studentId} className="flex items-center justify-between py-2 text-sm">
                  <Link
                    to={`/students/${resident.studentId}`}
                    className="font-medium text-slate-800 underline-offset-2 hover:underline"
                  >
                    {resident.fullName}
                  </Link>
                  <span className="text-xs text-slate-500">
                    заселён(а) {new Date(resident.checkInDate).toLocaleDateString('ru-RU')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900">Фотографии ({card.photos.length})</h2>
          {isAdmin && (
            <label
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 ${
                uploadBusy ? 'pointer-events-none opacity-60' : ''
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              {uploadBusy ? 'Загрузка…' : 'Загрузить фото'}
              <input
                type="file"
                accept={ROOM_PHOTO_ACCEPT}
                className="hidden"
                disabled={uploadBusy}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void onUpload(file);
                }}
              />
            </label>
          )}
        </div>
        <p className="mt-1 text-xs text-slate-500">
          PNG, JPEG или WebP до 10 МБ; лимита количества нет. Рендер файлов — через IPC
          (R-D-42/47/50).
        </p>
        {card.photos.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">Фотографий пока нет.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-3">
            {card.photos.map((photo) => (
              <PhotoItem
                key={photo.id}
                photo={photo}
                isAdmin={Boolean(isAdmin)}
                onSetMain={onSetMain}
                onDelete={setDeletePhoto}
              />
            ))}
          </div>
        )}
      </section>

      <section className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-slate-900">История заселений</h2>
        </div>
        {card.recentAccommodations.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium text-slate-700">Записей нет</p>
            <p className="mt-1 text-sm text-slate-500">
              История появится после этапа «Заселение» (Э6) — сейчас это реальное состояние
              данных.
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Студент
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Заселение
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Выселение
                </th>
                <th className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Статус
                </th>
              </tr>
            </thead>
            <tbody>
              {card.recentAccommodations.map((item) => (
                <tr key={item.id} className="border-b border-slate-100 last:border-b-0">
                  <td className="px-4 py-2.5 text-slate-800">{item.fullName}</td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {new Date(item.checkInDate).toLocaleDateString('ru-RU')}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {item.checkOutDate
                      ? new Date(item.checkOutDate).toLocaleDateString('ru-RU')
                      : '—'}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">
                    {item.status === 'ACTIVE'
                      ? 'Активно'
                      : item.status === 'COMPLETED'
                        ? 'Завершено'
                        : 'Отменено'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <EntityFormDialog
        open={editOpen && Boolean(card)}
        title="Редактирование комнаты"
        fields={roomFields}
        defaults={editDefaults}
        schema={roomSchema}
        onSubmit={handleEditSubmit}
        onClose={() => setEditOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(deletePhoto)}
        title="Удалить фотографию?"
        message={`Файл «${deletePhoto?.originalFileName ?? ''}» будет удалён безвозвратно.`}
        confirmLabel="Удалить"
        danger
        busy={uploadBusy}
        onConfirm={() => void onDeletePhoto()}
        onCancel={() => setDeletePhoto(null)}
      />
    </div>
  );
}
