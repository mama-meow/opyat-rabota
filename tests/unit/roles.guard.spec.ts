import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../../src/backend/common/decorators/roles.decorator';
import { RolesGuard } from '../../src/backend/common/guards/roles.guard';
import type { RoleCode } from '../../src/shared/constants/roles';

/**
 * RolesGuard (ARCHITECTURE §6.5, API §10): права только на Backend.
 */
function makeContext(handler: object, user?: { role: RoleCode }): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => (user ? { user } : {}),
    }),
  } as unknown as ExecutionContext;
}

function handlerWithRoles(...roles: RoleCode[]): object {
  const handler = (): void => undefined;
  Reflect.defineMetadata(ROLES_KEY, roles, handler);
  return handler;
}

describe('RolesGuard', () => {
  const guard = new RolesGuard(new Reflector());

  it('без @Roles — доступ разрешён', () => {
    expect(guard.canActivate(makeContext(() => undefined, { role: 'COMMANDANT' }))).toBe(true);
  });

  it('@Roles(ADMIN) с пользователем ADMIN — доступ разрешён', () => {
    expect(guard.canActivate(makeContext(handlerWithRoles('ADMIN'), { role: 'ADMIN' }))).toBe(true);
  });

  it('@Roles(ADMIN) с пользователем COMMANDANT — 403 (отказ)', () => {
    expect(
      guard.canActivate(makeContext(handlerWithRoles('ADMIN'), { role: 'COMMANDANT' })),
    ).toBe(false);
  });

  it('@Roles(ADMIN, COMMANDANT) допускает обе роли', () => {
    expect(
      guard.canActivate(makeContext(handlerWithRoles('ADMIN', 'COMMANDANT'), { role: 'COMMANDANT' })),
    ).toBe(true);
    expect(
      guard.canActivate(makeContext(handlerWithRoles('ADMIN', 'COMMANDANT'), { role: 'ADMIN' })),
    ).toBe(true);
  });

  it('@Roles(ADMIN) без пользователя — отказ', () => {
    expect(guard.canActivate(makeContext(handlerWithRoles('ADMIN')))).toBe(false);
  });
});
