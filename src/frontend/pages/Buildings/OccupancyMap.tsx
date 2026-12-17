import { useNavigate } from 'react-router-dom';
import type {
  OccupancyFloor,
  OccupancyRoom,
  RoomConditionValue,
  RoomOccupancyValue,
} from '@shared/types/structures';

/**
 * Линейная визуализация этажей и комнат (ТЗ §7.5): этажи сверху вниз
 * (верхний этаж — первый), комнаты — горизонтальным рядом («лентой»).
 * Цвет = вычисляемая занятость (ТЗ §7.4); состояние MAINTENANCE/CLOSED
 * показывается дополнительно (технический статус ≠ занятость, D1).
 */

function chipClasses(condition: RoomConditionValue, occupancy: RoomOccupancyValue): string {
  if (condition === 'CLOSED') return 'border-slate-400 bg-slate-200 text-slate-700';
  if (condition === 'MAINTENANCE') return 'border-slate-300 bg-slate-100 text-slate-600';
  switch (occupancy) {
    case 'FULL':
      return 'border-red-200 bg-red-50 text-red-700';
    case 'PARTIALLY_OCCUPIED':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    default:
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  }
}

const CONDITION_LABELS: Record<RoomConditionValue, string> = {
  AVAILABLE: '',
  MAINTENANCE: 'ремонт',
  CLOSED: 'закрыта',
};

function RoomChip({ room }: { room: OccupancyRoom }) {
  const navigate = useNavigate();
  const title = `Комната ${room.number}: ${room.occupied} из ${room.capacity}${
    room.condition !== 'AVAILABLE' ? ` · состояние: ${CONDITION_LABELS[room.condition]}` : ''
  }`;
  return (
    <button
      type="button"
      title={title}
      onClick={() => navigate(`/rooms/rooms/${room.id}`)}
      className={`flex min-w-24 flex-col items-center rounded-md border px-3 py-1.5 transition-colors hover:shadow-sm ${chipClasses(
        room.condition,
        room.occupancy,
      )}`}
    >
      <span className="text-sm font-semibold leading-tight">{room.number}</span>
      <span className="text-xs leading-tight opacity-80">
        {room.occupied}/{room.capacity}
        {room.condition !== 'AVAILABLE' ? ` · ${CONDITION_LABELS[room.condition]}` : ''}
      </span>
    </button>
  );
}

interface OccupancyMapProps {
  floors: OccupancyFloor[];
  /** Администратор видит кнопку «Добавить комнату» на этаже (R-D-49). */
  isAdmin?: boolean;
  onAddRoom?: (floorId: string) => void;
}

export function OccupancyMap({ floors, isAdmin, onAddRoom }: OccupancyMapProps) {
  // Верхний этаж сверху: этаж с большим номером — выше по визуализации.
  const ordered = [...floors].sort((a, b) => b.floorNumber - a.floorNumber);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
        <span className="font-medium text-slate-700">Легенда:</span>
        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800">
          Свободна
        </span>
        <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800">
          Частично занята
        </span>
        <span className="rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-red-700">
          Занята
        </span>
        <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-slate-600">
          Ремонт
        </span>
        <span className="rounded-full border border-slate-400 bg-slate-200 px-2 py-0.5 text-slate-700">
          Закрыта
        </span>
      </div>

      {ordered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-4 py-8 text-center">
          <p className="text-sm font-medium text-slate-700">Этажи не созданы</p>
          <p className="mt-1 text-sm text-slate-500">
            {isAdmin
              ? 'Добавьте этаж в разделе «Этажи», затем комнаты.'
              : 'Структура корпуса ещё не создана администратором.'}
          </p>
        </div>
      ) : (
        ordered.map((floor) => (
          <div
            key={floor.id}
            className="flex flex-wrap items-start gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm"
          >
            <div className="flex w-32 shrink-0 flex-col border-r border-slate-100 pr-3">
              <span className="text-sm font-semibold text-slate-900">
                Этаж {floor.floorNumber}
              </span>
              {floor.name && <span className="text-xs text-slate-500">{floor.name}</span>}
              {isAdmin && onAddRoom && (
                <button
                  type="button"
                  className="mt-1 self-start text-xs font-medium text-slate-700 underline-offset-2 hover:underline"
                  onClick={() => onAddRoom(floor.id)}
                >
                  + Комната
                </button>
              )}
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap gap-2">
              {floor.rooms.length === 0 ? (
                <span className="text-sm text-slate-400">Комнат нет</span>
              ) : (
                floor.rooms.map((room) => <RoomChip key={room.id} room={room} />)
              )}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
