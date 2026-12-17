import { RequestMethod } from '@nestjs/common';
import { DormitoriesController } from '../../src/backend/modules/dormitories/dormitories.controller';
import { BuildingsController } from '../../src/backend/modules/buildings/buildings.controller';
import { FloorsController } from '../../src/backend/modules/floors/floors.controller';
import { RoomsController } from '../../src/backend/modules/rooms/rooms.controller';

/**
 * RBAC и отсутствие DELETE для структур (R-D-46/R-D-49, API §16.4–16.7):
 * чтение — ADMIN + COMMANDANT, изменения — только ADMIN; маршруты удаления
 * общежитий/корпусов/этажей/комнат не регистрируются (удаление фото —
 * отдельный маршрут, к удалению структур отношения не имеет).
 */

interface RouteInfo {
  name: string;
  httpMethod: RequestMethod;
  path: string;
  roles: string[] | undefined;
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

const ALL_CONTROLLERS = [
  { title: 'dormitories', ctl: DormitoriesController, prefix: 'dormitories' },
  { title: 'buildings', ctl: BuildingsController, prefix: 'buildings' },
  { title: 'floors', ctl: FloorsController, prefix: 'floors' },
  { title: 'rooms', ctl: RoomsController, prefix: 'rooms' },
];

describe('structures (Э5): маршруты и RBAC (R-D-49)', () => {
  it('каждый контроллер зарегистрирован под своим префиксом', () => {
    for (const { ctl, prefix } of ALL_CONTROLLERS) {
      expect(Reflect.getMetadata('path', ctl)).toBe(prefix);
    }
  });

  it('на каждом маршруте заданы роли (нет «открытых» методов)', () => {
    for (const { title, ctl } of ALL_CONTROLLERS) {
      const routes = routesOf(ctl);
      expect(routes.length).toBeGreaterThan(0);
      for (const r of routes) {
        expect({ controller: title, route: r.name, roles: r.roles }).toEqual({
          controller: title,
          route: r.name,
          roles: expect.any(Array),
        });
        expect(r.roles?.length).toBeGreaterThan(0);
      }
    }
  });

  it('чтение (GET) доступно ADMIN и COMMANDANT', () => {
    for (const { title, ctl } of ALL_CONTROLLERS) {
      for (const r of routesOf(ctl).filter((x) => x.httpMethod === RequestMethod.GET)) {
        expect({ controller: title, route: r.name, roles: r.roles }).toEqual({
          controller: title,
          route: r.name,
          roles: ['ADMIN', 'COMMANDANT'],
        });
      }
    }
  });

  it('изменения (POST/PATCH) — только ADMIN', () => {
    for (const { title, ctl } of ALL_CONTROLLERS) {
      for (const r of routesOf(ctl).filter(
        (x) => x.httpMethod === RequestMethod.POST || x.httpMethod === RequestMethod.PATCH,
      )) {
        expect({ controller: title, route: r.name, roles: r.roles }).toEqual({
          controller: title,
          route: r.name,
          roles: ['ADMIN'],
        });
      }
    }
  });

  it('DELETE структур не регистрируется (R-D-46: CRUD без Delete)', () => {
    for (const { title, ctl } of ALL_CONTROLLERS) {
      const deletes = routesOf(ctl).filter((r) => r.httpMethod === RequestMethod.DELETE);
      const structureDeletes = deletes.filter((r) => !r.path.includes('photos'));
      expect({ controller: title, deletes: structureDeletes.map((r) => r.path) }).toEqual({
        controller: title,
        deletes: [],
      });
    }
  });

  it('маршрута DELETE /rooms/:id нет, удаление фото — отдельный маршрут', () => {
    const routes = routesOf(RoomsController);
    expect(routes.some((r) => r.httpMethod === RequestMethod.DELETE && r.path === ':id')).toBe(
      false,
    );
    const photoDelete = route(routes, RequestMethod.DELETE, ':id/photos/:photoId');
    expect(photoDelete.roles).toEqual(['ADMIN']);
  });
});

describe('structures (Э5): состав маршрутов (API §16.4–16.7)', () => {
  it('dormitories: list/create/get/update', () => {
    const routes = routesOf(DormitoriesController);
    expect(route(routes, RequestMethod.GET, '/').name).toBe('list');
    expect(route(routes, RequestMethod.POST, '/').name).toBe('create');
    expect(route(routes, RequestMethod.GET, ':id').name).toBe('get');
    expect(route(routes, RequestMethod.PATCH, ':id').name).toBe('update');
    expect(routes).toHaveLength(4);
  });

  it('buildings: list/create/get/update + карта занятости', () => {
    const routes = routesOf(BuildingsController);
    expect(route(routes, RequestMethod.GET, ':id/occupancy').name).toBe('occupancy');
    expect(route(routes, RequestMethod.GET, ':id/occupancy').roles).toEqual([
      'ADMIN',
      'COMMANDANT',
    ]);
    expect(routes).toHaveLength(5);
  });

  it('floors: list/create/update (GET /floors/:id не предусмотрен — §16.6)', () => {
    const routes = routesOf(FloorsController);
    expect(routes.map((r) => `${RequestMethod[r.httpMethod]} ${r.path}`)).toEqual([
      'GET /',
      'POST /',
      'PATCH :id',
    ]);
    expect(routes).toHaveLength(3);
  });

  it('rooms: list/create/get/update + фото (upload/setMain/remove)', () => {
    const routes = routesOf(RoomsController);
    expect(routes.map((r) => `${RequestMethod[r.httpMethod]} ${r.path}`)).toEqual([
      'GET /',
      'POST /',
      'GET :id',
      'PATCH :id',
      'POST :id/photos',
      'PATCH :id/photos/:photoId',
      'DELETE :id/photos/:photoId',
    ]);
  });
});
