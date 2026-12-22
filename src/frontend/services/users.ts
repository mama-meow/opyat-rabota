import { API_PREFIX } from '@shared/constants/api';
import type { UserView } from '@shared/types/auth';
import type { PageMeta } from '@shared/types/students';
import type { RoleCode } from '@shared/constants/roles';
import { request, requestList } from './auth';

const BASE = `${API_PREFIX}/users`;
const ROLES = `${API_PREFIX}/roles`;

/** Строка справочника ролей (GET /roles, API §16.2). */
export interface RoleView {
  id: string;
  code: RoleCode;
  name: string;
  description: string | null;
}

export interface UsersQuery {
  page?: number;
  limit?: number;
  search?: string;
  role?: RoleCode | '';
  isActive?: boolean;
}

/** Список пользователей (API §16.2: пагинация, search, filter[role], filter[isActive]). */
export function fetchUsers(query: UsersQuery = {}): Promise<{
  data: UserView[];
  meta: PageMeta;
}> {
  const params: Record<string, string | number> = {};
  if (query.page !== undefined) params.page = query.page;
  if (query.limit !== undefined) params.limit = query.limit;
  if (query.search) params.search = query.search;
  if (query.role) params['filter[role]'] = query.role;
  if (query.isActive !== undefined) params['filter[isActive]'] = String(query.isActive);
  return requestList<UserView>({ method: 'GET', path: BASE, query: params });
}

/** Справочник ролей — для смены роли (PATCH принимает roleId — UUID). */
export function fetchRoles(): Promise<RoleView[]> {
  return request<RoleView[]>({ method: 'GET', path: ROLES });
}

export interface CreateUserInput {
  username: string;
  password: string;
  fullName?: string;
  role: RoleCode;
}

export function createUser(input: CreateUserInput): Promise<UserView> {
  return request<UserView>({ method: 'POST', path: BASE, body: input });
}

export interface UpdateUserInput {
  fullName?: string;
  roleId?: string;
  isActive?: boolean;
}

/** PATCH /users/:id: пароль не меняется здесь — только reset-password. */
export function updateUser(id: string, patch: UpdateUserInput): Promise<UserView> {
  return request<UserView>({ method: 'PATCH', path: `${BASE}/${id}`, body: patch });
}

/** POST /users/:id/reset-password — отзывает сессии пользователя (tokenVersion+1). */
export function resetUserPassword(id: string, newPassword: string): Promise<UserView> {
  return request<UserView>({
    method: 'POST',
    path: `${BASE}/${id}/reset-password`,
    body: { newPassword },
  });
}
