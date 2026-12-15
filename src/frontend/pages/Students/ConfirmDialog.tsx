import { Button } from '@/components/ui/button';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  /** Опасное действие — подсветка кнопки. */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Диалог подтверждения (архив/удаление) — состояние UX §13.4. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Подтвердить',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-title"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
        <h2 id="confirm-title" className="text-base font-semibold text-slate-900">
          {title}
        </h2>
        <p className="mt-2 whitespace-pre-line text-sm text-slate-600">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onCancel}
            disabled={busy}
          >
            Отмена
          </Button>
          <Button
            onClick={onConfirm}
            disabled={busy}
            className={
              danger ? 'bg-red-600 hover:bg-red-700 focus-visible:outline-red-600' : undefined
            }
          >
            {busy ? 'Выполняется…' : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
