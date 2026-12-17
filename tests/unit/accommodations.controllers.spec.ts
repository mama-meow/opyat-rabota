import { RequestMethod } from '@nestjs/common';
import { AccommodationsController } from '../../src/backend/modules/accommodations/accommodations.controller';

/**
 * Маршруты и RBAC модуля accommodations (Э6, API §16.8, R-D-45/R-D-54):
 * операции — ADMIN + COMMANDANT; отмена заселения — только ADMIN;
 * выселение/отмена — @HttpCode(200), остальные POST — 201 по умолчанию.
 */

interface RouteInfo {
  name: string;
  httpMethod: RequestMethod;
  path: string;
  roles: string[] | undefined;
  httpCode?: number;
}

function routesOf(controller: { prototype: object }): RouteInfo[] {
  const proto = controller.prototype as Record<string, unknown>;
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor')
    .map((name) => {
      const handler = proto[name];
      if (typeof handler !== 'function') return null;
      const httpMethod = Reflect.getMetadata('method', handler) as RequestMethod | undefined;
      if (httpMethod === undefined) return null;
      return {
        name,
        httpMethod,
        path: Reflect.getMetadata('path', handler) as string,
        roles: Reflect.getMetadata('roles', handler) as string[] | undefined,
        httpCode: Reflect.getMetadata('__httpCode__', handler) as number | undefined,
      };
    })
    .filter((route): route is RouteInfo => route !== null);
}

function route(routes: RouteInfo[], httpMethod: RequestMethod, path: string): RouteInfo {
  const found = routes.find((r) => r.httpMethod === httpMethod && r.path === path);
  if (!found) {
    throw new Error(
      `Маршрут не найден: ${RequestMethod[httpMethod]} ${path} (есть: ${routes
        .map((r) => `${RequestMethod[r.httpMethod]} ${r.path}`)
        .join(', ')})`,
    );
  }
  return found;
}

const ROUTES = routesOf(AccommodationsController);

describe('accommodations (Э6): маршруты (API §16.8)', () => {
  it('контроллер зарегистрирован под префиксом accommodations', () => {
    expect(Reflect.getMetadata('path', AccommodationsController)).toBe('accommodations');
  });

  it('зарегистрированы все 6 операций', () => {
    expect(ROUTES).toHaveLength(6);
    route(ROUTES, RequestMethod.GET, '/');
    route(ROUTES, RequestMethod.GET, ':id');
    route(ROUTES, RequestMethod.POST, '/');
    route(ROUTES, RequestMethod.POST, ':id/checkout');
    route(ROUTES, RequestMethod.POST, 'relocate');
    route(ROUTES, RequestMethod.POST, ':id/cancel');
  });

  it('на каждом маршруте заданы роли (нет «открытых» методов)', () => {
    for (const r of ROUTES) {
      expect({ route: r.name, roles: r.roles }).toEqual({
        route: r.name,
        roles: expect.any(Array),
      });
      expect(r.roles?.length).toBeGreaterThan(0);
    }
  });

  it('чтение и операции доступны ADMIN и COMMANDANT (R-D-45)', () => {
    const operable = [
      route(ROUTES, RequestMethod.GET, '/'),
      route(ROUTES, RequestMethod.GET, ':id'),
      route(ROUTES, RequestMethod.POST, '/'),
      route(ROUTES, RequestMethod.POST, ':id/checkout'),
      route(ROUTES, RequestMethod.POST, 'relocate'),
    ];
    for (const r of operable) {
      expect({ route: r.name, roles: r.roles }).toEqual({
        route: r.name,
        roles: ['ADMIN', 'COMMANDANT'],
      });
    }
  });

  it('отмена заселения — только ADMIN (R-D-54)', () => {
    const cancel = route(ROUTES, RequestMethod.POST, ':id/cancel');
    expect(cancel.roles).toEqual(['ADMIN']);
  });

  it('выселение и отмена отвечают 200, остальные POST — 201 по умолчанию', () => {
    expect(route(ROUTES, RequestMethod.POST, ':id/checkout').httpCode).toBe(200);
    expect(route(ROUTES, RequestMethod.POST, ':id/cancel').httpCode).toBe(200);
    expect(route(ROUTES, RequestMethod.POST, '/').httpCode).toBeUndefined();
    expect(route(ROUTES, RequestMethod.POST, 'relocate').httpCode).toBeUndefined();
  });
});
