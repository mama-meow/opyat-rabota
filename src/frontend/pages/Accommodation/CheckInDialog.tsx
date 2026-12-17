import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchStudents } from '@/services/students';
import { fetchRooms } from '@/services/structures';
import { checkInAccommodation } from '@/services/accommodations';
import { localToday } from './format';

interface CheckInDialogProps {
  open: boolean;
  onClose: () => void;
  /** После успешного заселения (родитель инвалидирует кэш). */
  onSaved: () => void;
}

/**
 * Диалог заселения (ТЗ §8.1): выбор студента без проживания, комнаты
 * с местами и дата ≤ сегодня (R-D-51). Порядок проверок — на сервере.
 */
export function CheckInDialog({ open, onClose, onSaved }: CheckInDialogProps) {
  const [search, setSearch] = useState('');
  const [studentId, setStudentId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [checkInDate, setCheckInDate] = useState(localToday());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setSearch('');
      setStudentId('');
      setRoomId('');
      setCheckInDate(localToday());
      setError('');
      setBusy(false);
    }
  }, [open]);

  const students = useQuery({
    queryKey: ['accommodations', 'check-in-students', search],
    queryFn: () =>
      fetchStudents({ status: 'ACTIVE', living: 'none', search, limit: 50, sort: 'lastName:asc' }),
    enabled: open,
  });

  const rooms = useQuery({
    queryKey: ['accommodations', 'check-in-rooms'],
    queryFn: () => fetchRooms({ condition: 'AVAILABLE', limit: 100 }),
    enabled: open,
  });

  // Только комнаты со свободными местами (полные — не предлагаем)
  const freeRooms = useMemo(
    () => (rooms.data?.data ?? []).filter((room) => room.occupancy !== 'FULL'),
    [rooms.data],
  );

  if (!open) return null;

  const today = localToday();
  const canSubmit = Boolean(studentId && roomId && checkInDate && !busy);

  async function submit() {
    setBusy(true);
    setError('');
    try {
      await checkInAccommodation({ studentId, roomId, checkInDate });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось заселить студента.');
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkin-title"
    >
      <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
        <h2 id="checkin-title" className="text-base font-semibold text-slate-900">
          Заселение
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          Дата заселения — не позже сегодняшнего дня (R-D-51).
        </p>

        <div className="mt-4 space-y-3">
          <div>
            <label className="block text-sm font-medium text-slate-700" htmlFor="checkin-search">
              Студент без проживания
            </label>
            <input
              id="checkin-search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Поиск по ФИО…"
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
            />
            <select
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              className="mt-2 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
              aria-label="Студент"
            >
              <option value="">
                {students.isLoading
                  ? 'Загрузка студентов…'
                  : (students.data?.data.length ?? 0) === 0
                    ? 'Студенты без проживания не найдены'
                    : '— выберите студента —'}
              </option>
              {students.data?.data.map((s) => (
                <option key={s.id} value={s.id}>
                  {[s.lastName, s.firstName, s.middleName].filter(Boolean).join(' ')}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700" htmlFor="checkin-room">
              Комната (только со свободными местами)
            </label>
            <select
              id="checkin-room"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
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
            <label className="block text-sm font-medium text-slate-700" htmlFor="checkin-date">
              Дата заселения
            </label>
            <input
              id="checkin-date"
              type="date"
              value={checkInDate}
              max={today}
              onChange={(e) => setCheckInDate(e.target.value)}
              className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
            />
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
            {busy ? 'Выполняется…' : 'Заселить'}
          </Button>
        </div>
      </div>
    </div>
  );
}
