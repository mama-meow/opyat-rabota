import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchRooms } from '@/services/structures';
import { relocateAccommodation } from '@/services/accommodations';
import type { AccommodationView } from '@shared/types/accommodations';
import { addDaysIso, formatDateRu, localToday } from './format';

interface RelocateDialogProps {
  open: boolean;
  record: AccommodationView | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Диалог переселения (ТЗ §8.3, R-D-55): дата D — первый день в новой
 * комнате, значит min = дата заселения + 1; D ≤ сегодня (иначе кнопка
 * выключена — заселение в день заселения или раньше сервер отвергает 422).
 * Новая комната ≠ текущей (400), только со свободными местами.
 */
export function RelocateDialog({ open, record, onClose, onSaved }: RelocateDialogProps) {
  const [newRoomId, setNewRoomId] = useState('');
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const today = localToday();
  const minDate = record ? addDaysIso(record.checkInDate, 1) : today;

  useEffect(() => {
    if (open && record) {
      setNewRoomId('');
      setDate(minDate > today ? '' : minDate);
      setError('');
      setBusy(false);
    }
    // minDate вычисляется из record — менять состояние можно только при открытии
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record]);

  const rooms = useQuery({
    queryKey: ['accommodations', 'relocate-rooms'],
    queryFn: () => fetchRooms({ condition: 'AVAILABLE', limit: 100 }),
    enabled: open,
  });

  // Кандидаты: не текущая комната и не полностью занятая
  const freeRooms = useMemo(
    () =>
      (rooms.data?.data ?? []).filter(
        (room) => room.id !== record?.roomId && room.occupancy !== 'FULL',
      ),
    [rooms.data, record],
  );

  if (!open || !record) return null;

  const dateAllowed = Boolean(date) && date >= minDate && date <= today;
  const canSubmit = Boolean(newRoomId && dateAllowed && !busy);

  async function submit() {
    if (!record) return;
    setBusy(true);
    setError('');
    try {
      await relocateAccommodation({
        studentId: record.studentId,
        newRoomId,
        date,
      });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось переселить студента.');
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="relocate-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
        <h2 id="relocate-title" className="text-base font-semibold text-slate-900">
          Переселение
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          {record.fullName} · текущая комн. {record.roomNumber} · заселён(а){' '}
          {formatDateRu(record.checkInDate)}. Старая запись закроется датой D−1, новая
          откроется датой D (R-D-55).
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <label className="block text-sm font-medium text-slate-700" htmlFor="relocate-room">
              Новая комната
            </label>
            <select
              id="relocate-room"
              value={newRoomId}
              onChange={(e) => setNewRoomId(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
            >
              <option value="">
                {rooms.isLoading
                  ? 'Загрузка комнат…'
                  : freeRooms.length === 0
                    ? 'Комнаты со свободными местами не найдены'
                    : '— выберите комнату —'}
              </option>
              {freeRooms.map((room) => (
                <option key={room.id} value={room.id}>
                  Комн. {room.number} · мест {room.capacity} · занято {room.occupiedCount}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700" htmlFor="relocate-date">
              Дата переселения (первый день в новой комнате)
            </label>
            <input
              id="relocate-date"
              type="date"
              value={date}
              min={minDate}
              max={today}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
            />
            {minDate > today && (
              <p className="mt-1 text-xs text-amber-700">
                Сегодня ещё ≤ даты заселения — переселение станет доступно с{' '}
                {formatDateRu(minDate)}.
              </p>
            )}
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onClose}
            disabled={busy}
          >
            Отмена
          </Button>
          <Button onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? 'Выполняется…' : 'Переселить'}
          </Button>
        </div>
      </div>
    </div>
  );
}
