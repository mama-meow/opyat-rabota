import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  COMMANDANT_STUDENT_EDITABLE_FIELDS,
  type StudentView,
} from '@shared/types/students';
import {
  createStudent,
  emptyStudentForm,
  formFromStudent,
  formToPayload,
  updateStudent,
  type StudentFormValues,
} from '@/services/students';

/** Zod-схема — зеркало DTO Backend (валидация сервера остаётся решающей). */
const studentSchema = z.object({
  lastName: z.string().trim().min(1, 'Фамилия обязательна.').max(100, 'Не более 100 символов.'),
  firstName: z.string().trim().min(1, 'Имя обязательно.').max(100, 'Не более 100 символов.'),
  middleName: z.string().trim().max(100, 'Не более 100 символов.'),
  birthDate: z
    .string()
    .refine((v) => v === '' || /^\d{4}-\d{2}-\d{2}$/.test(v), 'Формат даты: ГГГГ-ММ-ДД.'),
  gender: z.union([z.enum(['MALE', 'FEMALE']), z.literal('')]),
  phone: z.string().trim().max(32, 'Не более 32 символов.'),
  registrationAddress: z.string().trim().max(500, 'Не более 500 символов.'),
  educationalInstitution: z.string().trim().max(200, 'Не более 200 символов.'),
  faculty: z.string().trim().max(200, 'Не более 200 символов.'),
  specialty: z.string().trim().max(200, 'Не более 200 символов.'),
  studentGroup: z.string().trim().max(50, 'Не более 50 символов.'),
  documentType: z.string().trim().max(100, 'Не более 100 символов.'),
  documentNumber: z.string().trim().max(50, 'Не более 50 символов.'),
  note: z.string().trim().max(2000, 'Не более 2000 символов.'),
});

interface StudentFormDialogProps {
  open: boolean;
  mode: 'create' | 'edit';
  student?: StudentView | null;
  onClose: () => void;
  onSaved: () => void;
}

interface FieldProps {
  label: string;
  name: keyof StudentFormValues;
  register: ReturnType<typeof useForm<StudentFormValues>>['register'];
  error?: string;
  disabled?: boolean;
  type?: string;
  hint?: string;
}

function Field({ label, name, register, error, disabled, type = 'text', hint }: FieldProps) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-slate-600">
        {label}
        {disabled && hint ? <span className="text-slate-400"> · {hint}</span> : null}
      </span>
      <input
        type={type}
        disabled={disabled}
        className={`mt-1 w-full rounded-md border px-3 py-2 text-sm text-slate-900 outline-none transition-colors ${
          error ? 'border-red-400' : 'border-slate-300 focus:border-slate-500'
        } bg-white disabled:bg-slate-50 disabled:text-slate-500`}
        {...register(name)}
      />
      {error && <span className="mt-0.5 block text-xs text-red-600">{error}</span>}
    </label>
  );
}

/**
 * Диалог создания/редактирования студента (ТЗ §6.1).
 * COMMANDANT при редактировании видит и может изменить только белый список
 * полей (R-D-39); проверка 403 — на Backend, здесь — UX.
 */
export function StudentFormDialog({
  open,
  mode,
  student,
  onClose,
  onSaved,
}: StudentFormDialogProps) {
  const { user } = useAuth();
  const isCommandantEdit = mode === 'edit' && user?.role === 'COMMANDANT';
  const editable = isCommandantEdit
    ? new Set<string>(COMMANDANT_STUDENT_EDITABLE_FIELDS)
    : null;

  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<StudentFormValues>({
    resolver: zodResolver(studentSchema),
    defaultValues: emptyStudentForm(),
  });

  useEffect(() => {
    if (!open) return;
    reset(mode === 'edit' && student ? formFromStudent(student) : emptyStudentForm());
  }, [open, mode, student, reset]);

  if (!open) return null;

  const onSubmit = async (values: StudentFormValues) => {
    try {
      let payload = formToPayload(values);
      if (editable) {
        payload = Object.fromEntries(
          Object.entries(payload).filter(([key]) => editable.has(key)),
        ) as typeof payload;
      }
      if (mode === 'create') {
        await createStudent(payload);
      } else if (student) {
        await updateStudent(student.id, payload);
      }
      onSaved();
    } catch (e) {
      if (e instanceof ApiError) {
        setError('root.serverError', { message: e.message });
      } else {
        setError('root.serverError', { message: 'Не удалось сохранить студента.' });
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
      aria-labelledby="student-form-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 id="student-form-title" className="text-base font-semibold text-slate-900">
            {mode === 'create' ? 'Новый студент' : 'Редактирование студента'}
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
          onSubmit={handleSubmit(onSubmit)}
          noValidate
        >
          {isCommandantEdit && (
            <p className="mb-3 rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-600">
              Комендант редактирует только контактные и учебные поля: телефон, адрес, факультет,
              специальность, группа, примечание. Остальные поля изменяет администратор.
            </p>
          )}
          {rootError && (
            <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{rootError}</p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field
              label="Фамилия *"
              name="lastName"
              register={register}
              error={errors.lastName?.message}
              disabled={Boolean(editable && !editable.has('lastName'))}
            />
            <Field
              label="Имя *"
              name="firstName"
              register={register}
              error={errors.firstName?.message}
              disabled={Boolean(editable && !editable.has('firstName'))}
            />
            <Field
              label="Отчество"
              name="middleName"
              register={register}
              error={errors.middleName?.message}
              disabled={Boolean(editable && !editable.has('middleName'))}
            />
            <Field
              label="Дата рождения"
              name="birthDate"
              type="date"
              register={register}
              error={errors.birthDate?.message}
              disabled={Boolean(editable && !editable.has('birthDate'))}
            />
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Пол</span>
              <select
                disabled={Boolean(editable && !editable.has('gender'))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 disabled:bg-slate-50 disabled:text-slate-500"
                {...register('gender')}
              >
                <option value="">—</option>
                <option value="MALE">Мужской</option>
                <option value="FEMALE">Женский</option>
              </select>
              {errors.gender && (
                <span className="mt-0.5 block text-xs text-red-600">{errors.gender.message}</span>
              )}
            </label>
            <Field
              label="Телефон"
              name="phone"
              register={register}
              error={errors.phone?.message}
              disabled={Boolean(editable && !editable.has('phone'))}
            />
            <Field
              label="Учебное заведение"
              name="educationalInstitution"
              register={register}
              error={errors.educationalInstitution?.message}
              disabled={Boolean(editable && !editable.has('educationalInstitution'))}
            />
            <Field
              label="Факультет"
              name="faculty"
              register={register}
              error={errors.faculty?.message}
              disabled={Boolean(editable && !editable.has('faculty'))}
            />
            <Field
              label="Специальность"
              name="specialty"
              register={register}
              error={errors.specialty?.message}
              disabled={Boolean(editable && !editable.has('specialty'))}
            />
            <Field
              label="Группа"
              name="studentGroup"
              register={register}
              error={errors.studentGroup?.message}
              disabled={Boolean(editable && !editable.has('studentGroup'))}
            />
            <Field
              label="Тип документа"
              name="documentType"
              register={register}
              error={errors.documentType?.message}
              disabled={Boolean(editable && !editable.has('documentType'))}
            />
            <Field
              label="Номер документа"
              name="documentNumber"
              register={register}
              error={errors.documentNumber?.message}
              disabled={Boolean(editable && !editable.has('documentNumber'))}
            />
            <label className="block sm:col-span-2">
              <span className="text-xs font-medium text-slate-600">Адрес регистрации</span>
              <input
                type="text"
                disabled={Boolean(editable && !editable.has('registrationAddress'))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 disabled:bg-slate-50 disabled:text-slate-500"
                {...register('registrationAddress')}
              />
              {errors.registrationAddress && (
                <span className="mt-0.5 block text-xs text-red-600">
                  {errors.registrationAddress.message}
                </span>
              )}
            </label>
            <label className="block sm:col-span-2">
              <span className="text-xs font-medium text-slate-600">Примечание</span>
              <textarea
                rows={3}
                disabled={Boolean(editable && !editable.has('note'))}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-slate-500 disabled:bg-slate-50 disabled:text-slate-500"
                {...register('note')}
              />
              {errors.note && (
                <span className="mt-0.5 block text-xs text-red-600">{errors.note.message}</span>
              )}
            </label>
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
          <Button onClick={handleSubmit(onSubmit)} disabled={isSubmitting}>
            {isSubmitting ? 'Сохранение…' : mode === 'create' ? 'Добавить' : 'Сохранить'}
          </Button>
        </div>
      </div>
    </div>
  );
}
