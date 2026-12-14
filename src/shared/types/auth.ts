import type { RoleCode } from '../constants/roles';

/** Аутентифицированный пользователь (то, что видит Backend после проверки токена). */
export interface AuthUser {
  id: string;
  username: string;
  fullName: string | null;
  role: RoleCode;
}

/** Ответ POST /auth/login (API §16.1). */
export interface LoginResult {
  accessToken: string;
  /** Срок жизни токена в секундах (12 ч — R-D-13). */
  expiresIn: number;
  user: AuthUser;
}

/** Ответ GET /setup/status. */
export interface SetupStatus {
  needsSetup: boolean;
}

/** Пользователь в ответах API (без passwordHash — никогда). */
export interface UserView {
  id: string;
  username: string;
  fullName: string | null;
  role: RoleCode;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}
