import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, KeyRound, Pencil, Plus, Search, UserCheck, UserX } from 'lucide-react';
import { z } from 'zod';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import {
  createUser,
  fetchRoles,
  fetchUsers,
  resetUserPassword,
  updateUser,
} from '@/services/users';
import { ROLE_ADMIN, ROLE_CODES, type RoleCode } from '@shared/constants/roles';
import type { UserView } from '@shared/types/auth';
import { EntityFormDialog, type FormValues } from '../Buildings/EntityFormDialog';
import { ConfirmDialog } from '../Students/ConfirmDialog';

const ROLE_LABELS: Record<RoleCode, string> = {
  ADMIN: 'Администратор',
  COMMANDANT: 'Комендант',
};

/** Пароль — зеркало IsStrongPassword Backend (R-D-72): 8–128, буква + цифра. */
const passwordRule = z
  .string()
  .min(8, 'Пароль: от 8 до 128 символов.')
  .max(128, 'Пароль: от 8 до 128 символов.')
  .refine((v) => /\p{L}/u.test(v) && /\p{N}/u.test(v), 'Пароль: нужна хотя бы одна буква и одна цифра.');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** POST /users (API §16.2). */
const createSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Логин: от 3 до 64 символов.')
    .max(64, 'Логин: от 3 до 64 символов.'),
  password: passwordRule,
  fullName: z.string().trim().max(200, 'ФИО: не более 200 символов.'),
  role: z.enum(['ADMIN', 'COMMANDANT']),
});

/** PATCH /users/:id: fullName, roleId, isActive. */
const editSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, 'ФИО обязательно.')
    .max(200, 'ФИО: не более 200 символов.'),
  roleId: z.string().regex(UUID_RE, 'Выберите роль.'),
  isActive: z.enum(['true', 'false']),
});

/** POST /users/:id/reset-password. */
const resetSchema = z
  .object({
    password: passwordRule,
    confirm: z.string(),
  })
  .refine((values) => values.password === values.confirm, {
    message: 'Пароли не совпадают.',
    path: ['confirm'],
  });

type DialogState =
  | { mode: 'create' }
  | { mode: 'edit'; user: UserView }
  | { mode: 'reset'; user: UserView }
  | null;

/**
 * Управление пользователями (ТЗ §5.1, API §16.2, только ADMIN):
 * список с фильтрами/поиском, создание, изменение ФИО/роли/статуса,
 * админ-сброс пароля. Удаления нет — только деактивация (R-D-38);
 * защита последнего активного ADMIN — на Backend (409), здесь показ ошибки.
 */
export function UsersPage() {
  const queryClient = useQueryClient();
  const { user: currentUser } = useAuth();

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'' | RoleCode>('');
  const [statusFilter, setStatusFilter] = useState<'' | 'true' | 'false'>('');
  const [page, setPage] = useState(0);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [confirmUser, setConfirmUser] = useState<UserView | null>(null);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(0);
  }, [search, roleFilter, statusFilter]);

  const params = useMemo(
    () => ({
      page: page + 1,
      limit: 20,
      search,
      role: roleFilter,
      isActive: statusFilter === '' ? undefined : statusFilter === 'true',
    }),
    [page, search, roleFilter, statusFilter],
  );

  const usersQuery = useQuery({
    queryKey: ['users', params],
    queryFn: () => fetchUsers(params),
    placeholderData: keepPreviousData,
  });

  const rolesQuery = useQuery({
    queryKey: ['roles'],
    queryFn: fetchRoles,
    staleTime: 5 * 60 * 1000,
  });

  const rows = usersQuery.data?.data ?? [];
  const meta = usersQuery.data?.meta;
  const pageCount = meta?.totalPages ?? 0;
  const roles = rolesQuery.data ?? [];

  async function invalidate(): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: ['users'] });
  }

  async function onCreate(values: FormValues): Promise<void> {
    await createUser({
      username: values.username.trim(),
      password: values.password,
      fullName: values.fullName.trim() || undefined,
      role: values.role as RoleCode,
    });
    setDialog(null);
    setNotice({ kind: 'success', text: 'Пользователь создан.' });
    await invalidate();
  }

  async function onEdit(values: FormValues, target: UserView): Promise<void> {
    const currentRoleId = roles.find((role) => role.code === target.role)?.id;
    const patch: { fullName: string; roleId?: string; isActive?: boolean } = {
      fullName: values.fullName.trim(),
    };
    if (values.roleId !== currentRoleId) patch.roleId = values.roleId;
    const targetActive = values.isActive === 'true';
    if (targetActive !== target.isActive) patch.isActive = targetActive;

    await updateUser(target.id, patch);
    setDialog(null);
    setNotice({ kind: 'success', text: 'Изменения сохранены.' });
    await invalidate();
  }

  async function onResetPassword(values: FormValues, target: UserView): Promise<void> {
    await resetUserPassword(target.id, values.password);
    setDialog(null);
    setNotice({
      kind: 'success',
      text: `Пароль пользователя «${target.username}» изменён, его сессии отозваны.`,
    });
    await invalidate();
  }

  /** Деактивация/активация: 409 последнего ADMIN приходит с Backend (R-D-38). */
  async function onToggleActive(target: UserView): Promise<void> {
    setToggleBusy(true);
    try {
      await updateUser(target.id, { isActive: !target.isActive });
      setNotice({
        kind: 'success',
        text: target.isActive
          ? `Пользователь «${target.username}» деактивирован.`
          : `Пользователь «${target.username}» активирован.`,
      });
      await invalidate();
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof ApiError ? error.message : 'Не удалось изменить статус.',
      });
    } finally {
      setToggleBusy(false);
      setConfirmUser(null);
    }
  }

  const createDefaults: FormValues = { username: '', password: '', fullName: '', role: 'COMMANDANT' };
  const editDefaults: FormValues | null =
    dialog?.mode === 'edit'
      ? {
          fullName: dialog.user.fullName ?? '',
          roleId: roles.find((role) => role.code === dialog.user.role)?.id ?? '',
          isActive: dialog.user.isActive ? 'true' : 'false',
        }
      : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Пользователи</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Учётные записи и роли ADMIN/COMMANDANT (ТЗ §5, только администратор)
          </p>
        </div>
        <Button onClick={() => setDialog({ mode: 'create' })}>
          <Plus className="h-4 w-4" />
          Добавить пользователя
        </Button>
      </div>

      {notice && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-4 py-3 text-sm ${
            notice.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
          role="status"
        >
          {notice.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
        <div className="relative min-w-64 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Поиск по логину или ФИО…"
            className="w-full rounded-md border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 outline-none focus:border-slate-500"
            aria-label="Поиск пользователей"
          />
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Роль
          <select
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as '' | RoleCode)}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-500"
          >
            <option value="">Все</option>
            {ROLE_CODES.map((code) => (
              <option key={code} value={code}>
                {ROLE_LABELS[code]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Статус
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as '' | 'true' | 'false')}
            className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 outline-none focus:border-slate-500"
          >
            <option value="">Все</option>
            <option value="true">Активные</option>
            <option value="false">Деактивированные</option>
          </select>
        </label>
        {(search || roleFilter || statusFilter) && (
          <Button
            className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
            onClick={() => {
              setSearchInput('');
              setSearch('');
              setRoleFilter('');
              setStatusFilter('');
            }}
          >
            Сбросить
          </Button>
        )}
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
        {usersQuery.error ? (
          <div className="px-4 py-10 text-center text-sm text-red-600">
            {usersQuery.error instanceof ApiError
              ? usersQuery.error.message
              : 'Не удалось загрузить пользователей.'}
          </div>
        ) : usersQuery.isLoading ? (
          <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>
        ) : rows.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-medium text-slate-700">Пользователи не найдены</p>
            <p className="mt-1 text-sm text-slate-500">
              {search || roleFilter || statusFilter
                ? 'Измените фильтры.'
                : 'Создайте учётную запись кнопкой «Добавить пользователя».'}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                {['Логин', 'ФИО', 'Роль', 'Статус', 'Последний вход', 'Действия'].map((header) => (
                  <th
                    key={header}
                    className="px-4 py-2.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500"
                  >
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-slate-100 last:border-b-0">
                  <td className="px-4 py-2.5 font-medium text-slate-900">
                    {row.username}
                    {row.id === currentUser?.id && (
                      <span className="ml-2 text-xs font-normal text-slate-400">вы</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-slate-700">{row.fullName ?? '—'}</td>
                  <td className="px-4 py-2.5 text-slate-700">{ROLE_LABELS[row.role]}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                        row.isActive
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {row.isActive ? 'Активен' : 'Деактивирован'}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">
                    {row.lastLoginAt
                      ? new Date(row.lastLoginAt).toLocaleString('ru-RU')
                      : '—'}
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-right">
                    <div className="inline-flex gap-2">
                      <Button
                        className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
                        onClick={() => setDialog({ mode: 'edit', user: row })}
                        title="Изменить ФИО, роль или статус"
                      >
                        <Pencil className="h-4 w-4" />
                        Изменить
                      </Button>
                      <Button
                        className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
                        onClick={() => setDialog({ mode: 'reset', user: row })}
                        title="Задать новый пароль (сессии отозваны)"
                      >
                        <KeyRound className="h-4 w-4" />
                        Пароль
                      </Button>
                      <Button
                        className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
                        onClick={() => setConfirmUser(row)}
                        title={row.isActive ? 'Деактивировать' : 'Активировать'}
                      >
                        {row.isActive ? <UserX className="h-4 w-4" /> : <UserCheck className="h-4 w-4" />}
                        {row.isActive ? 'Деактивировать' : 'Активировать'}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {meta && meta.total > 0 && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>
            Всего: {meta.total} · Страница {meta.page} из {Math.max(meta.totalPages, 1)}
            {usersQuery.isFetching && !usersQuery.isLoading ? ' · обновление…' : ''}
          </span>
          <div className="flex items-center gap-2">
            <Button
              className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
              Назад
            </Button>
            <Button
              className="bg-slate-100 px-3 py-1.5 text-slate-700 hover:bg-slate-200"
              disabled={page + 1 >= pageCount}
              onClick={() => setPage((p) => p + 1)}
            >
              Вперёд
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      {/* Создание */}
      <EntityFormDialog
        open={dialog?.mode === 'create'}
        title="Новый пользователь"
        fields={[
          { name: 'username', label: 'Логин *', hint: 'от 3 символов' },
          { name: 'fullName', label: 'ФИО' },
          { name: 'password', label: 'Пароль *', type: 'password', span2: true },
          {
            name: 'role',
            label: 'Роль *',
            type: 'select',
            options: ROLE_CODES.map((code) => ({ value: code, label: ROLE_LABELS[code] })),
          },
        ]}
        defaults={createDefaults}
        schema={createSchema}
        submitLabel="Создать"
        onSubmit={onCreate}
        onClose={() => setDialog(null)}
      />

      {/* Редактирование */}
      <EntityFormDialog
        open={dialog?.mode === 'edit'}
        title={dialog?.mode === 'edit' ? `Пользователь: ${dialog.user.username}` : ''}
        fields={[
          { name: 'fullName', label: 'ФИО *', span2: true },
          {
            name: 'roleId',
            label: 'Роль *',
            type: 'select',
            options: roles.map((role) => ({
              value: role.id,
              label: `${ROLE_LABELS[role.code]} (${role.name})`,
            })),
          },
          {
            name: 'isActive',
            label: 'Статус',
            type: 'select',
            options: [
              { value: 'true', label: 'Активен' },
              { value: 'false', label: 'Деактивирован' },
            ],
          },
        ]}
        defaults={editDefaults ?? { fullName: '', roleId: '', isActive: 'true' }}
        schema={editSchema}
        onSubmit={(values) =>
          dialog?.mode === 'edit' ? onEdit(values, dialog.user) : Promise.resolve()
        }
        onClose={() => setDialog(null)}
      />

      {/* Сброс пароля */}
      <EntityFormDialog
        open={dialog?.mode === 'reset'}
        title={dialog?.mode === 'reset' ? `Новый пароль: ${dialog.user.username}` : ''}
        fields={[
          { name: 'password', label: 'Новый пароль *', type: 'password' },
          { name: 'confirm', label: 'Повторите пароль *', type: 'password' },
        ]}
        defaults={{ password: '', confirm: '' }}
        schema={resetSchema}
        submitLabel="Сменить пароль"
        onSubmit={(values) =>
          dialog?.mode === 'reset' ? onResetPassword(values, dialog.user) : Promise.resolve()
        }
        onClose={() => setDialog(null)}
      />

      <ConfirmDialog
        open={confirmUser !== null}
        title={confirmUser?.isActive ? 'Деактивировать пользователя?' : 'Активировать пользователя?'}
        message={
          confirmUser
            ? confirmUser.isActive
              ? `Пользователь «${confirmUser.username}» потеряет доступ к систему (учётная запись останется, вход будет невозможен). Действие можно отменить повторной активацией.`
              : `Вернуть доступ для «${confirmUser.username}»?`
            : ''
        }
        confirmLabel={confirmUser?.isActive ? 'Деактивировать' : 'Активировать'}
        danger={confirmUser?.isActive ?? false}
        busy={toggleBusy}
        onCancel={() => setConfirmUser(null)}
        onConfirm={() => {
          if (confirmUser) void onToggleActive(confirmUser);
        }}
      />
    </div>
  );
}
