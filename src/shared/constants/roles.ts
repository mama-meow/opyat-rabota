/** Коды ролей (DATABASE_DESIGN §8.1: Role.code IN ('ADMIN','COMMANDANT')). */
export type RoleCode = 'ADMIN' | 'COMMANDANT';

export const ROLE_ADMIN: RoleCode = 'ADMIN';
export const ROLE_COMMANDANT: RoleCode = 'COMMANDANT';

export const ROLE_CODES: readonly RoleCode[] = [ROLE_ADMIN, ROLE_COMMANDANT];

export function isRoleCode(value: unknown): value is RoleCode {
  return value === ROLE_ADMIN || value === ROLE_COMMANDANT;
}
