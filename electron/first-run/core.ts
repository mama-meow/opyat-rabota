/**
 * Первичная инициализация PostgreSQL (Э10, R-D-14/R-D-17/R-D-75):
 * проверка доступности СУБД, `prisma migrate deploy` + сид, автонастройка
 * роли и БД через psql. Модуль без импорта `electron` — логика общая для
 * окна-мастера и CLI `scripts/first-run/init-db.ts` (без дублирования).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';

/** Разобранные параметры подключения из DATABASE_URL. */
export interface PgTarget {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}

/** Результат шага инициализации: 'ready' — можно запускать Backend. */
export type InitStep = 'ready' | 'pg_unreachable' | 'auth' | 'db_missing' | 'unknown';

export interface InitResult {
  step: InitStep;
  /** Безопасная деталь ошибки (без строк подключения и секретов). */
  detail?: string;
}

/** Разбор `postgresql://user:pass@host:port/db` → параметры; неверный URL → null. */
export function parseDatabaseUrl(url: string | undefined): PgTarget | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') return null;
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!database) return null;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) return null;
  const port = parsed.port ? Number(parsed.port) : 5432;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return {
    host,
    port,
    user: parsed.username ? decodeURIComponent(parsed.username) : '',
    password: parsed.password ? decodeURIComponent(parsed.password) : '',
    database,
  };
}

/** Случайный токен (R-D-17): буквы/цифры, криптостойкий. */
export function randomToken(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

/** TCP-проверка PostgreSQL: false — СУБД не установлена или служба не запущена. */
export function probeTcp(host: string, port: number, timeoutMs = 3000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** Классификация вывода утилит PostgreSQL для мастера (R-D-75). */
export function classifyToolError(text: string): InitStep {
  if (
    /connection refused|could not connect|etimedout|timed out|timeout expired|server closed|no response|cannot connect|psql не найден|утилита postgresql/i.test(
      text,
    )
  ) {
    return 'pg_unreachable';
  }
  if (
    /password authentication failed|no password supplied|pg_hba|role .* does not exist|authentication failed|authentication required/i.test(
      text,
    )
  ) {
    return 'auth';
  }
  if (/database .* does not exist|unknown database/i.test(text)) {
    return 'db_missing';
  }
  return 'unknown';
}

/**
 * Безопасная деталь ошибки: строки подключения → `<connection>`,
 * абсолютные пути → `<path>`, длина ≤ 300 (R-D-71: без секретов/паролей).
 */
export function sanitizeDetail(text: string): string {
  return text
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s'"<>]+/g, '<connection>')
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, '<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

/** Имя БД/роли допускает только безопасный набор (защита от инъекции в SQL). */
export function isSafeIdentifier(value: string): boolean {
  return /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(value);
}

/** Поиск psql: PSQL_PATH → Program Files (R-D-14: PG ставится отдельно). */
export function findPsql(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.PSQL_PATH) return env.PSQL_PATH;
  const exe = process.platform === 'win32' ? 'psql.exe' : 'psql';
  const roots =
    process.platform === 'win32'
      ? ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']
      : ['/usr/local/pgsql/bin', '/usr/bin'];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    try {
      const versions = readdirSync(root).sort().reverse();
      for (const version of versions) {
        const candidate = join(root, version, 'bin', exe);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* нет доступа — пробуем PATH ниже */
    }
  }
  try {
    const out = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['psql'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const first = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (first) return first;
  } catch {
    /* нет в PATH */
  }
  return null;
}

/** Ошибка инициализации с классификацией для мастера. */
export class InitError extends Error {
  readonly step: InitStep;
  constructor(step: InitStep, message: string) {
    super(message);
    this.step = step;
  }
}

/**
 * SQL автонастройки: роль с паролем из DATABASE_URL и БД-владелец.
 * Идемпотентно (IF NOT EXISTS); пароль экранируется, имена — только
 * безопасный набор символов.
 *
 * CREATE DATABASE нельзя выполнять внутри функции/транзакции (PostgreSQL) —
 * поэтому условное создание БД выполняется psql-макрокомандой `\gexec`
 * отдельной командой от DO-блока роли.
 */
export function buildSetupSql(target: PgTarget): string {
  if (!isSafeIdentifier(target.user) || !isSafeIdentifier(target.database)) {
    throw new InitError('unknown', 'Некорректное имя роли или базы данных в DATABASE_URL.');
  }
  const passwordLiteral = `'${target.password.replace(/'/g, "''")}'`;
  return [
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${target.user}') ` +
      `THEN CREATE ROLE ${target.user} WITH LOGIN PASSWORD ${passwordLiteral} CREATEDB; ` +
      `ELSE ALTER ROLE ${target.user} WITH LOGIN PASSWORD ${passwordLiteral} CREATEDB; END IF; END $$;`,
    `SELECT format('CREATE DATABASE %I OWNER %I', '${target.database}', '${target.user}') ` +
      `WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${target.database}')`,
    '\\gexec',
  ].join('\n');
}

/** Выполнение SQL в psql от имени суперпользователя (пароль — в env, не в argv). */
export function runPsqlAsSuperuser(
  psql: string,
  superuser: string,
  superPassword: string,
  sql: string,
  opts: { env?: NodeJS.ProcessEnv; host?: string; port?: number } = {},
): void {
  const host = opts.host ?? '127.0.0.1';
  const port = opts.port ?? 5432;
  try {
    execFileSync(
      psql,
      ['-U', superuser, '-h', host, '-p', String(port), '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1', '-w', '-t', '-A', '-f', '-'],
      {
        input: sql,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...(opts.env ?? process.env), PGPASSWORD: superPassword },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = sanitizeDetail(`${err.stderr ?? ''} ${err.message ?? ''}`);
    const step = classifyToolError(detail);
    if (step === 'auth') {
      throw new InitError('auth', 'Неверный пароль суперпользователя PostgreSQL.');
    }
    if (step === 'pg_unreachable') {
      throw new InitError(
        'pg_unreachable',
        `PostgreSQL недоступен на ${host}:${port}. Запустите службу PostgreSQL и повторите.`,
      );
    }
    throw new InitError('unknown', `Ошибка выполнения SQL: ${detail}`);
  }
}

/** Автонастройка роли и БД (R-D-75, вариант «Настроить автоматически»). */
export function setupRoleAndDatabase(
  target: PgTarget,
  opts: { superuser?: string; superPassword: string; env?: NodeJS.ProcessEnv },
): void {
  const psql = findPsql(opts.env);
  if (!psql) {
    throw new InitError(
      'pg_unreachable',
      'Не найден psql.exe. Установите PostgreSQL 18 (см. инструкцию) или задайте PSQL_PATH.',
    );
  }
  runPsqlAsSuperuser(
    psql,
    opts.superuser ?? 'postgres',
    opts.superPassword,
    buildSetupSql(target),
    { env: opts.env, host: target.host, port: target.port },
  );
}

/** Чтение DATABASE_URL из secrets.env. */
export function readDatabaseUrl(secretsFile: string): string | null {
  if (!existsSync(secretsFile)) return null;
  const content = readFileSync(secretsFile, 'utf8');
  return /^DATABASE_URL=(.+)$/m.exec(content)?.[1]?.trim() ?? null;
}

/** Путь к Prisma CLI внутри установленного приложения. */
export function prismaCliPath(appPath: string): string {
  return join(appPath, 'node_modules', 'prisma', 'build', 'index.js');
}

/**
 * `prisma migrate deploy` из установленного приложения: CLI и схема лежат
 * в каталоге установки; Node-интерпретатор — сам Electron (ELECTRON_RUN_AS_NODE),
 * системный Node на чистой машине не требуется (Q-OPS-01).
 */
export function runMigrateDeploy(appPath: string, databaseUrl: string): InitResult {
  const cli = prismaCliPath(appPath);
  if (!existsSync(cli)) {
    return {
      step: 'unknown',
      detail: 'Не найден Prisma CLI (node_modules/prisma). Переустановите приложение.',
    };
  }
  const schema = join(appPath, 'prisma', 'schema.prisma');
  if (!existsSync(schema)) {
    return { step: 'unknown', detail: 'Не найдена prisma/schema.prisma. Переустановите приложение.' };
  }
  const res = spawnSync(process.execPath, [cli, 'migrate', 'deploy', '--schema', schema], {
    cwd: appPath,
    encoding: 'utf8',
    timeout: 180_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DATABASE_URL: databaseUrl },
  });
  if (res.status === 0) return { step: 'ready' };
  const text = `${res.stderr ?? ''}${res.stdout ?? ''}${res.error?.message ?? ''}`;
  return { step: classifyToolError(text), detail: sanitizeDetail(text) };
}

/** Сид ролей (ADMIN/COMMANDANT) — prisma/seed.mjs, единообразно в dev и prod. */
export function runSeed(appPath: string, databaseUrl: string): InitResult {
  const seed = join(appPath, 'prisma', 'seed.mjs');
  if (!existsSync(seed)) {
    return { step: 'unknown', detail: 'Не найден prisma/seed.mjs. Переустановите приложение.' };
  }
  const res = spawnSync(process.execPath, [seed], {
    cwd: appPath,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DATABASE_URL: databaseUrl },
  });
  if (res.status === 0) return { step: 'ready' };
  const text = `${res.stderr ?? ''}${res.stdout ?? ''}${res.error?.message ?? ''}`;
  return { step: classifyToolError(text), detail: sanitizeDetail(text) };
}

/**
 * Полная автонастройка (R-D-75): роль/БД через psql → migrate deploy → сид.
 * Используется окном-мастером и CLI `scripts/first-run/init-db.ts`.
 */
export function configureDatabase(opts: {
  appPath: string;
  secretsFile: string;
  superuser?: string;
  superPassword: string;
  env?: NodeJS.ProcessEnv;
}): InitResult {
  const url = readDatabaseUrl(opts.secretsFile);
  const target = parseDatabaseUrl(url ?? undefined);
  if (!url || !target) {
    return { step: 'unknown', detail: 'В secrets.env отсутствует корректный DATABASE_URL.' };
  }
  try {
    setupRoleAndDatabase(target, {
      superuser: opts.superuser,
      superPassword: opts.superPassword,
      env: opts.env,
    });
  } catch (e) {
    const err = e as InitError;
    return { step: err.step ?? 'unknown', detail: err.message };
  }
  const migrate = runMigrateDeploy(opts.appPath, url);
  if (migrate.step !== 'ready') return migrate;
  return runSeed(opts.appPath, url);
}
