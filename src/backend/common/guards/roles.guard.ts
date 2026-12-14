import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RoleCode } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { ROLES_KEY } from '../decorators/roles.decorator';

/**
 * RBAC на уровне маршрута (ARCHITECTURE §6.5). Без @Roles — доступ
 * разрешён (аутентификацию проверяет JwtAuthGuard). Права — только Backend.
 */
@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<RoleCode[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required || required.length === 0) return true;

    const request = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    const user = request.user;
    return !!user && required.includes(user.role);
  }
}
