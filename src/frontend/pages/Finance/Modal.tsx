import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface ModalProps {
  open: boolean;
  title: string;
  description?: string;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/**
 * Модальное окно финансовых форм (единый стиль диалогов Э6/Э7):
 * overlay, заголовок, описание, кнопки в футере.
 */
export function Modal({ open, title, description, busy, onClose, children, footer }: ModalProps) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="finance-modal-title"
    >
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
        <h2 id="finance-modal-title" className="text-base font-semibold text-slate-900">
          {title}
        </h2>
        {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
        <div className="mt-4 space-y-3">{children}</div>
        <div className="mt-5 flex justify-end gap-2">
          {footer ?? (
            <Button
              className="bg-slate-100 text-slate-700 hover:bg-slate-200"
              onClick={onClose}
              disabled={busy}
            >
              Закрыть
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Стиль поля формы (единый для всех диалогов Э7). */
export const inputClass =
  'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500';

/** Подпись поля формы. */
export function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-slate-700" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
    </div>
  );
}
