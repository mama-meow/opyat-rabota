import { RequestMethod } from '@nestjs/common';
import { TariffsController } from '../../src/backend/modules/tariffs/tariffs.controller';
import { ChargesController } from '../../src/backend/modules/charges/charges.controller';
import { PaymentsController } from '../../src/backend/modules/payments/payments.controller';
import { FinancialAdjustmentsController } from '../../src/backend/modules/financial-adjustments/financial-adjustments.controller';
import { FinancePeriodsController } from '../../src/backend/modules/finance-periods/finance-periods.controller';
import { FinanceAnalyticsController } from '../../src/backend/modules/finance/finance-analytics.controller';

/**
 * Маршруты и RBAC финансового модуля (Э7, API §16.9–16.14, R-D-59):
 * чтение начислений/платежей/периодов — A/C; тарифы-мутации, генерация,
 * отмена платежа, корректировки, close/reopen, аналитика — только A;
 * на каждом маршруте роли обязательны (нет «открытых» методов).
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

function prefix(controller: object, expected: string): void {
  expect(Reflect.getMetadata('path', controller)).toBe(expected);
}

const A = 'ADMIN';
const C = 'COMMANDANT';

describe('finance (Э7): маршруты (API §16.9–16.14)', () => {
  it('контроллеры зарегистрированы под ожидаемыми префиксами', () => {
    prefix(TariffsController, 'tariffs');
    prefix(ChargesController, 'charges');
    prefix(PaymentsController, 'payments');
    prefix(FinancialAdjustmentsController, 'financial-adjustments');
    prefix(FinancePeriodsController, 'finance-periods');
    prefix(FinanceAnalyticsController, 'finance');
  });

  it('tariffs: 4 операции (чтение A/C, мутации только A)', () => {
    const routes = routesOf(TariffsController);
    expect(routes).toHaveLength(4);
    expect(route(routes, RequestMethod.GET, '/').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.GET, ':id').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.POST, '/').roles).toEqual([A]);
    expect(route(routes, RequestMethod.PATCH, ':id').roles).toEqual([A]);
  });

  it('charges: чтение A/C, ручное начисление и генерация только A; generate → 200', () => {
    const routes = routesOf(ChargesController);
    expect(routes).toHaveLength(4);
    expect(route(routes, RequestMethod.GET, '/').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.GET, ':id').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.POST, '/').roles).toEqual([A]);
    const generate = route(routes, RequestMethod.POST, 'generate');
    expect(generate.roles).toEqual([A]);
    expect(generate.httpCode).toBe(200);
  });

  it('payments: регистрация A/C, отмена только A; cancel → 200', () => {
    const routes = routesOf(PaymentsController);
    expect(routes).toHaveLength(4);
    expect(route(routes, RequestMethod.GET, '/').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.GET, ':id').roles).toEqual([A, C]);
    expect(route(routes, RequestMethod.POST, '/').roles).toEqual([A, C]);
    const cancel = route(routes, RequestMethod.POST, ':id/cancel');
    expect(cancel.roles).toEqual([A]);
    expect(cancel.httpCode).toBe(200);
  });

  it('financial-adjustments: все три операции только A', () => {
    const routes = routesOf(FinancialAdjustmentsController);
    expect(routes).toHaveLength(3);
    expect(route(routes, RequestMethod.GET, '/').roles).toEqual([A]);
    expect(route(routes, RequestMethod.GET, ':id').roles).toEqual([A]);
    expect(route(routes, RequestMethod.POST, '/').roles).toEqual([A]);
  });

  it('finance-periods: чтение A/C, close/reopen только A и → 200', () => {
    const routes = routesOf(FinancePeriodsController);
    expect(routes).toHaveLength(3);
    expect(route(routes, RequestMethod.GET, '/').roles).toEqual([A, C]);
    const close = route(routes, RequestMethod.POST, ':year/:month/close');
    expect(close.roles).toEqual([A]);
    expect(close.httpCode).toBe(200);
    const reopen = route(routes, RequestMethod.POST, ':year/:month/reopen');
    expect(reopen.roles).toEqual([A]);
    expect(reopen.httpCode).toBe(200);
  });

  it('finance/analytics: только A (R-D-61)', () => {
    const routes = routesOf(FinanceAnalyticsController);
    expect(routes).toHaveLength(1);
    const analytics = route(routes, RequestMethod.GET, 'analytics');
    expect(analytics.roles).toEqual([A]);
  });

  it('нет «открытых» маршрутов: у каждого заданы роли', () => {
    for (const controller of [
      TariffsController,
      ChargesController,
      PaymentsController,
      FinancialAdjustmentsController,
      FinancePeriodsController,
      FinanceAnalyticsController,
    ]) {
      for (const r of routesOf(controller)) {
        expect({ controller: controller.name, route: r.name, roles: r.roles }).toEqual({
          controller: controller.name,
          route: r.name,
          roles: r.roles?.length ? r.roles : undefined,
        });
        expect(r.roles?.length).toBeGreaterThan(0);
      }
    }
  });
});
