import { useEffect } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';

export type FormValues = Record<string, string>;

export interface FormFieldSpec {
  name: string;
  label: string;
  type?: 'text' | 'number' | 'textarea' | 'select' | 'password';
  options?: Array<{ value: string; label: string }>;
  hint?: string;
  /** Занимает две колонки. */
  span2?: boolean;
}

interface EntityFormDialogProps {
  open: boolean;
  title: string;
  fields: FormFieldSpec[];
  defaults: FormValues;
  /** Zod-схема — зеркало DTO Backend (валидация сервера остаётся решающей). */
  schema: z.ZodType<FormValues>;
  submitLabel?: string;
  onSubmit: (values: FormValues) => Promise<void>;
  onClose: () => void;
}

/**
 * Универсальный диалог создания/редактирования (Э5): общежитие, корпус,
 * этаж, комната. Значения формы — строки; числовые поля (capacity,
 * floorNumber) конвертируются в вызывающем коде после валидации.
 */
export function EntityFormDialog({
  open,
  title,
  fields,
  defaults,
  schema,
  submitLabel = 'Сохранить',
  onSubmit,
  onClose,
}: EntityFormDialogProps) {
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({
    // zod v4 + zodResolver: строгая типизация перегрузок не сходится для
    // Record<string, string> — касты только на этапе типов (рунтайм тот же).
    resolver: zodResolver(schema as never) as unknown as Resolver<FormValues>,
    defaultValues: defaults,
  });

  useEffect(() => {
    if (!open) return;
    reset(defaults);
  }, [open, defaults, reset]);

  if (!open) return null;

  const submit = async (values: FormValues) => {
    try {
      await onSubmit(values);
    } catch (e) {
      if (e instanceof ApiError) {
        setError('root.serverError', { message: e.message });
      } else {
        setError('root.serverError', { message: 'Не удалось сохранить.' });
      }
    }
  };

  const rootError = (
    errors.root as { serverError?: { message?: string } } | undefined
  )?.serverError?.message;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="entity-form-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 id="entity-form-title" className="text-base font-semibold text-slate-900">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Закрыть"
            className="rounded-md px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            ✕
          </button>
        </div>

        <form
          className="flex-1 overflow-y-auto px-5 py-4"
          onSubmit={handleSubmit(submit)}
          noValidate
        >
          {rootError && (
            <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{rootError}</p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {fields.map((field) => {
              const error = (errors as Record<string, { message?: string } | undefined>)[
                field.name
              ]?.message;
              const inputClass = `mt-1 w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-900 outline-none transition-colors ${
                error ? 'border-red-400' : 'border-slate-300 focus:border-slate-500'
              }`;

              if (field.type === 'select') {
                return (
                  <label key={field.name} className="block">
                    <span className="text-xs font-medium text-slate-600">{field.label}</span>
                    <select className={inputClass} {...register(field.name)}>
                      {field.options?.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    {error && <span className="mt-0.5 block text-xs text-red-600">{error}</span>}
                  </label>
                );
              }

              if (field.type === 'textarea') {
                return (
                  <label key={field.name} className={`block ${field.span2 ? 'sm:col-span-2' : ''}`}>
                    <span className="text-xs font-medium text-slate-600">{field.label}</span>
                    <textarea rows={3} className={inputClass} {...register(field.name)} />
                    {error && <span className="mt-0.5 block text-xs text-red-600">{error}</span>}
                  </label>
                );
              }

              return (
                <label key={field.name} className={`block ${field.span2 ? 'sm:col-span-2' : ''}`}>
                  <span className="text-xs font-medium text-slate-600">
                    {field.label}
                    {field.hint && <span className="text-slate-400"> · {field.hint}</span>}
                  </span>
                  <input
                    type={field.type === 'password' ? 'password' : 'text'}
                    inputMode={field.type === 'number' ? 'numeric' : undefined}
                    autoComplete={
                      field.type === 'password'
                        ? 'new-password'
                        : field.name === 'username'
                          ? 'username'
                          : undefined
                    }
                    className={inputClass}
                    {...register(field.name)}
                  />
                  {error && <span className="mt-0.5 block text-xs text-red-600">{error}</span>}
                </label>
              );
            })}
          </div>
        </form>

        <div className="flex justify-end gap-2 border-t border-slate-200 px-5 py-4">
          <Button
            className="bg-slate-100 text-slate-700 hover:bg-slate-200"
            onClick={onClose}
            disabled={isSubmitting}
          >
            Отмена
          </Button>
          <Button onClick={handleSubmit(submit)} disabled={isSubmitting}>
            {isSubmitting ? 'Сохранение…' : submitLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
