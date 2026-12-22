/**
 * Ядро first-run (Э10, R-D-14/R-D-75): разбор DATABASE_URL, классификация
 * ошибок PostgreSQL, безопасность SQL/деталей, TCP-проверка.
 * Модуль не импортирует `electron` — тестируется как обычный Node-модуль.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from '@jest/globals';
import {
  buildSetupSql,
  classifyToolError,
  findPsql,
  InitError,
  isSafeIdentifier,
  parseDatabaseUrl,
  probeTcp,
  randomToken,
  readDatabaseUrl,
  sanitizeDetail,
} from '../../electron/first-run/core';

describe('first-run: parseDatabaseUrl', () => {
  it('полный URL → параметры подключения', () => {
    const target = parseDatabaseUrl(
      'postgresql://dormitory:p%40ss@127.0.0.1:5433/dormitory_db?schema=public',
    );
    expect(target).toEqual({
      host: '127.0.0.1',
      port: 5433,
      user: 'dormitory',
      password: 'p@ss',
      database: 'dormitory_db',
    });
  });

  it('порт по умолчанию 5432; postgres:// (без l) тоже разбирается', () => {
    expect(parseDatabaseUrl('postgresql://u:p@host/db')).toMatchObject({ port: 5432 });
    expect(parseDatabaseUrl('postgres://u:p@host/db')).toMatchObject({ database: 'db' });
  });

  it('невалидные значения → null', () => {
    expect(parseDatabaseUrl(undefined)).toBeNull();
    expect(parseDatabaseUrl('не URL')).toBeNull();
    expect(parseDatabaseUrl('file:///etc/passwd')).toBeNull();
    expect(parseDatabaseUrl('postgresql://user@host')).toBeNull(); // нет имени БД
    expect(parseDatabaseUrl('postgresql://u:p@host:99999/db')).toBeNull(); // порт вне диапазона
  });
});

describe('first-run: classifyToolError', () => {
  it('СУБД недоступна → pg_unreachable', () => {
    expect(classifyToolError('connection to server at "127.0.0.1" failed: Connection refused')).toBe(
      'pg_unreachable',
    );
    expect(classifyToolError('psql: error: could not connect to server: Connection refused')).toBe(
      'pg_unreachable',
    );
  });

  it('ошибка входа/роли → auth', () => {
    expect(classifyToolError('FATAL: password authentication failed for user "dormitory"')).toBe(
      'auth',
    );
    expect(classifyToolError('FATAL: role "dormitory" does not exist')).toBe('auth');
    expect(classifyToolError('fe_sendauth: no password supplied')).toBe('auth');
  });

  it('нет базы → db_missing; прочее → unknown', () => {
    expect(classifyToolError('FATAL: database "dormitory_db" does not exist')).toBe('db_missing');
    expect(classifyToolError('ERROR: syntax error at or near "XXX"')).toBe('unknown');
  });
});

describe('first-run: sanitizeDetail (R-D-71: без секретов и путей)', () => {
  it('строки подключения → <connection>, пути → <path>, длина ≤ 300', () => {
    const raw =
      'psql: error: invalid URL postgresql://user:SECRETPASS@127.0.0.1:5432/db ' +
      'at C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
    const clean = sanitizeDetail(raw);
    expect(clean).not.toContain('SECRETPASS');
    expect(clean).toContain('<connection>');
    expect(clean).toContain('<path>');
    expect(sanitizeDetail('x'.repeat(500)).length).toBeLessThanOrEqual(300);
  });
});

describe('first-run: безопасность SQL', () => {
  it('isSafeIdentifier пропускает только безопасные имена', () => {
    expect(isSafeIdentifier('dormitory')).toBe(true);
    expect(isSafeIdentifier('dormitory_db')).toBe(true);
    expect(isSafeIdentifier('db; DROP TABLE users')).toBe(false);
    expect(isSafeIdentifier('1db')).toBe(false);
    expect(isSafeIdentifier('')).toBe(false);
  });

  it('buildSetupSql: идемпотентная автонастройка, пароль экранируется', () => {
    const sql = buildSetupSql({
      host: '127.0.0.1',
      port: 5432,
      user: 'dormitory',
      password: "pa'ss",
      database: 'dormitory_db',
    });
    expect(sql).toContain('IF NOT EXISTS (SELECT 1 FROM pg_roles');
    expect(sql).toContain('CREATE ROLE dormitory WITH LOGIN');
    expect(sql).toContain("pa''s"); // экранированная кавычка
    expect(sql).not.toContain("PASSWORD 'pa's'"); // неэкранированного нет
    // CREATE DATABASE нельзя выполнять внутри функции/транзакции (PostgreSQL):
    // условное создание БД — отдельной командой \gexec, не в DO-блоке
    expect(sql).toContain("format('CREATE DATABASE %I OWNER %I', 'dormitory_db', 'dormitory')");
    expect(sql).toContain('\\gexec');
    const doBlock = /DO \$\$([\s\S]*?)END \$\$;/.exec(sql)?.[1] ?? '';
    expect(doBlock).not.toContain('CREATE DATABASE');
  });

  it('buildSetupSql отклоняет инъекцию в имени роли → InitError', () => {
    expect(() =>
      buildSetupSql({
        host: '127.0.0.1',
        port: 5432,
        user: 'x; DROP TABLE "User"',
        password: 'p',
        database: 'dormitory_db',
      }),
    ).toThrow(InitError);
  });
});

describe('first-run: служебные функции', () => {
  it('randomToken: нужная длина и алфавит', () => {
    const token = randomToken(48);
    expect(token).toHaveLength(48);
    expect(token).toMatch(/^[a-zA-Z0-9]+$/);
    expect(randomToken(48)).not.toBe(token);
  });

  it('readDatabaseUrl читает URL из secrets.env; отсутствие файла → null', () => {
    const dir = mkdtempSync(join(tmpdir(), 'first-run-spec-'));
    try {
      const file = join(dir, 'secrets.env');
      expect(readDatabaseUrl(file)).toBeNull();
      writeFileSync(file, 'DATABASE_URL=postgresql://u:p@h/db\nJWT_SECRET=secret\n', 'utf8');
      expect(readDatabaseUrl(file)).toBe('postgresql://u:p@h/db');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('findPsql: PSQL_PATH берётся как есть', () => {
    expect(findPsql({ PSQL_PATH: 'C:\\custom\\psql.exe' })).toBe('C:\\custom\\psql.exe');
  });
});

describe('first-run: probeTcp', () => {
  it('открытый порт → true, закрытый → false', async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await probeTcp('127.0.0.1', port, 1000)).toBe(true);
      // незанятый порт: берём порт сервера сразу после закрытия
      await new Promise<void>((resolve) => server.close(() => resolve()));
      expect(await probeTcp('127.0.0.1', port, 1000)).toBe(false);
    } finally {
      server.close();
    }
  });
});
