/**
 * Общие хелперы интеграционных тестов (Э9): приложение на Supertest
 * (AppModule + те же глобальные настройки, что в main.ts), авторизация
 * и идемпотентная инициализация состояния (файлы тестов независимы
 * от порядка запуска).
 */
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../../src/backend/app.module';
import { AllExceptionsFilter } from '../../../src/backend/common/filters/all-exceptions.filter';
import { PrismaService } from '../../../src/backend/database/prisma.service';

const BASE = '/api/v1';

let app: INestApplication | null = null;

export interface ApiResult {
  status: number;
  // Ответы API — произвольный JSON (data/error), типизация в самих тестах
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
}

export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';

/** Ленивое создание приложения (один раз на файл теста). */
export async function getApp(): Promise<INestApplication> {
  if (app) return app;
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const created = moduleRef.createNestApplication({ logger: ['error', 'warn'] });
  created.setGlobalPrefix('api/v1');
  created.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  created.useGlobalFilters(new AllExceptionsFilter());
  created.enableShutdownHooks();
  await created.init();
  app = created;
  return created;
}

/** Закрыть приложение (Prisma, таймеры) — в afterAll каждого файла. */
export async function closeApp(): Promise<void> {
  if (app) {
    await app.close();
    app = null;
  }
}

/** HTTP-запрос к API: префикс /api/v1, опциональный Bearer-токен. */
export async function api(
  method: HttpMethod,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<ApiResult> {
  const server = (await getApp()).getHttpServer();
  let req = request(server)[method](`${BASE}${path}`);
  if (opts.token) req = req.set('Authorization', `Bearer ${opts.token}`);
  if (opts.body !== undefined) req = req.send(opts.body as object);
  const res = await req;
  return { status: res.status, body: res.body };
}

/** PrismaClient приложения — для проверок журнала в БД. */
export async function getPrisma(): Promise<PrismaService> {
  return (await getApp()).get(PrismaService);
}

// ---------- пользователи (идемпотентная инициализация) ----------

export const ADMIN_USER = {
  username: 'it_admin',
  password: 'AdminPass123',
  fullName: 'Интеграционный администратор',
};

export const COMMANDANT_USER = {
  username: 'it_cmd',
  password: 'CmdPass1234',
  fullName: 'Интеграционный комендант',
};

/** Токен администратора: вход, иначе setup первого админа + вход. */
export async function ensureAdmin(): Promise<string> {
  const login = async () =>
    api('post', '/auth/login', {
      body: { username: ADMIN_USER.username, password: ADMIN_USER.password },
    });

  const first = await login();
  if (first.status === 200) return first.body.data.accessToken;

  const setup = await api('post', '/setup/first-admin', {
    body: {
      username: ADMIN_USER.username,
      password: ADMIN_USER.password,
      fullName: ADMIN_USER.fullName,
    },
  });
  if (setup.status !== 201 && setup.status !== 409) {
    throw new Error(`setup/first-admin → ${setup.status}: ${JSON.stringify(setup.body)}`);
  }

  const again = await login();
  if (again.status !== 200) {
    throw new Error(`login после setup → ${again.status}: ${JSON.stringify(again.body)}`);
  }
  return again.body.data.accessToken;
}

/** Токен коменданта: вход, иначе создание через админа + вход. */
export async function ensureCommandant(adminToken: string): Promise<string> {
  const login = async () =>
    api('post', '/auth/login', {
      body: { username: COMMANDANT_USER.username, password: COMMANDANT_USER.password },
    });

  const first = await login();
  if (first.status === 200) return first.body.data.accessToken;

  const created = await api('post', '/users', {
    token: adminToken,
    body: {
      username: COMMANDANT_USER.username,
      password: COMMANDANT_USER.password,
      fullName: COMMANDANT_USER.fullName,
      role: 'COMMANDANT',
    },
  });
  if (created.status !== 201 && created.status !== 409) {
    throw new Error(`POST /users → ${created.status}: ${JSON.stringify(created.body)}`);
  }

  let again = await login();
  if (again.status !== 200) {
    // пользователь есть, но пароль не подходит (например, после сбоя
    // предыдущего файла тестов) — админ сбрасывает пароль (API §16.2)
    const users = await api('get', `/users?search=${encodeURIComponent(COMMANDANT_USER.username)}`, {
      token: adminToken,
    });
    const target = ((users.body?.data ?? []) as Array<{ id: string; username: string }>).find(
      (u) => u.username === COMMANDANT_USER.username,
    );
    if (!target) {
      throw new Error(`комендант не найден: ${JSON.stringify(users.body)}`);
    }
    const reset = await api('post', `/users/${target.id}/reset-password`, {
      token: adminToken,
      body: { newPassword: COMMANDANT_USER.password },
    });
    if (reset.status !== 200) {
      throw new Error(`reset-password → ${reset.status}: ${JSON.stringify(reset.body)}`);
    }
    again = await login();
  }
  if (again.status !== 200) {
    throw new Error(`login коменданта → ${again.status}: ${JSON.stringify(again.body)}`);
  }
  return again.body.data.accessToken;
}

// ---------- резервные копии ----------

export interface CreatedBackup {
  id: string;
}

/** POST /backups → 201, ожидание завершения (RUNNING → COMPLETED|FAILED). */
export async function createCompletedBackup(
  token: string,
  timeoutMs = 60_000,
): Promise<CreatedBackup> {
  const created = await api('post', '/backups', { token });
  if (created.status !== 201) {
    throw new Error(`POST /backups → ${created.status}: ${JSON.stringify(created.body)}`);
  }
  const id = created.body.data.id as string;

  const startedAt = Date.now();
  for (;;) {
    const res = await api('get', `/backups/${id}`, { token });
    if (res.status !== 200) {
      throw new Error(`GET /backups/${id} → ${res.status}: ${JSON.stringify(res.body)}`);
    }
    const status = res.body.data.status as string;
    if (status === 'COMPLETED') return { id };
    if (status === 'FAILED') {
      throw new Error(`копия ${id} FAILED: ${res.body.data.errorMessage}`);
    }
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`копия ${id} не завершилась за ${timeoutMs} мс`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

/** Ожидание статуса копии, отличного от RUNNING (для чужих копий). */
export async function waitForBackupSettled(
  token: string,
  id: string,
  timeoutMs = 60_000,
): Promise<string> {
  const startedAt = Date.now();
  for (;;) {
    const res = await api('get', `/backups/${id}`, { token });
    if (res.status !== 200) {
      throw new Error(`GET /backups/${id} → ${res.status}: ${JSON.stringify(res.body)}`);
    }
    const status = res.body.data.status as string;
    if (status !== 'RUNNING') return status;
    if (Date.now() - startedAt > timeoutMs) {
      throw new Error(`копия ${id} не завершилась за ${timeoutMs} мс`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
