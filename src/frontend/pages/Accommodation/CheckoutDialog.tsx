import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { checkOutAccommodation } from '@/services/accommodations';
import type { AccommodationView } from '@shared/types/accommodations';
import { formatDateRu, localToday } from './format';

interface CheckoutDialogProps {
  open: boolean;
  record: AccommodationView | null;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Диалог выселения (ТЗ §8.2): только дата ≥ даты заселения, без причины
 * `[R-D-53]`; backdating разрешён, верхней границы нет `[R-D-52]`.
 */
export function CheckoutDialog({ open, record, onClose, onSaved }: CheckoutDialogProps) {
  const [checkOutDate, setCheckOutDate] = useState(localToday());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open && record) {
      setCheckOutDate(localToday());
      setError('');
      setBusy(false);
    }
  }, [open, record]);

  if (!open || !record) return null;

  const minDate = record.checkInDate;

  async function submit() {
    if (!record) return;
    setBusy(true);
    setError('');
    try {
      await checkOutAccommodation(record.id, { checkOutDate });
      onSaved();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Не удалось выселить студента.');
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="checkout-title"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
        <h2 id="checkout-title" className="text-base font-semibold text-slate-900">
          Выселение
        </h2>
        <p className="mt-1 text-sm text-slate-500">
          {record.fullName} · комн. {record.roomNumber} · заселён(а){' '}
          {formatDateRu(record.checkInDate)}. Запись останется в истории.
        </p>

        <div className="mt-4">
          <label className="block text-sm font-medium text-slate-700" htmlFor="checkout-date">
            Дата выселения (не раньше {formatDateRu(minDate)})
          </label>
          <input
            id="checkout-date"
            type="date"
            value={checkOutDate}
            min={minDate}
            onChange={(e) => setCheckOutDate(e.target.value)}
            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500"
          />
        </div>

        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

        <div className="mt-5 flex justify-end gap-2">
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onClose}
            disabled={busy}
          >
            Отмена
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !checkOutDate}>
            {busy ? 'Выполняется…' : 'Выселить'}
          </Button>
        </div>
      </div>
    </div>
  );
}
