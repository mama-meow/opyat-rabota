import { SetMetadata } from '@nestjs/common';
import type { RoleCode } from '../../../shared/constants/roles';

export const ROLES_KEY = 'roles';

/** RBAC на уровне маршрута: @Roles('ADMIN'), @Roles('ADMIN', 'COMMANDANT'). */
export const Roles = (...roles: RoleCode[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
