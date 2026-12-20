/**
 * pgEnvFromUrl (Э9, R-D-71): разбор DATABASE_URL в PG*-переменные.
 * Регрессия: URL в PGDATABASE не работает (libpq не разбирает его как
 * строку подключения — pg_dump зависает), поэтому соединение передаётся
 * отдельными переменными окружения, без пароля в argv.
 */
import { describe, expect, test } from '@jest/globals';
import { BackupToolError, pgEnvFromUrl, restoreArgs } from '../../src/shared/pg-tools';

describe('pgEnvFromUrl: PG*-окружение из строки подключения', () => {
  test('полный URL → PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE', () => {
    const env = pgEnvFromUrl(
      'postgresql://user:p%40ss@127.0.0.1:5432/dormitory_db?schema=public',
    );
    expect(env).toEqual({
      PGHOST: '127.0.0.1',
      PGPORT: '5432',
      PGUSER: 'user',
      PGPASSWORD: 'p@ss', // percent-декодирование
      PGDATABASE: 'dormitory_db',
    });
    // посторонний параметр Prisma (schema) не попадает в PG*-окружение
    expect(Object.keys(env)).not.toContain('PGSCHEMA');
  });

  test('sslmode из query → PGSSLMODE; без порта и пароля — соответствующих ключей нет', () => {
    const env = pgEnvFromUrl('postgresql://admin@localhost/mydb?sslmode=require');
    expect(env).toEqual({
      PGHOST: 'localhost',
      PGDATABASE: 'mydb',
      PGUSER: 'admin',
      PGSSLMODE: 'require',
    });
    expect(env).not.toHaveProperty('PGPORT');
    expect(env).not.toHaveProperty('PGPASSWORD');
  });

  test('IPv6-хост: скобки убираются', () => {
    const env = pgEnvFromUrl('postgresql://admin:secret@[::1]:5433/db');
    expect(env.PGHOST).toBe('::1');
    expect(env.PGPORT).toBe('5433');
    expect(env.PGDATABASE).toBe('db');
  });

  test('postgres:// (без l) тоже разбирается', () => {
    const env = pgEnvFromUrl('postgres://u:p@h:1/x');
    expect(env).toEqual({ PGHOST: 'h', PGPORT: '1', PGUSER: 'u', PGPASSWORD: 'p', PGDATABASE: 'x' });
  });

  test('ошибки разбора → BackupToolError с безопасным сообщением', () => {
    const invalid = [
      'не URL вовсе',
      'file:///etc/passwd',
      'mysql://user@host/db',
      'postgresql://user@host', // нет имени БД
      '',
    ];
    for (const value of invalid) {
      expect(() => pgEnvFromUrl(value)).toThrow(BackupToolError);
      try {
        pgEnvFromUrl(value);
      } catch (e) {
        const message = (e as Error).message;
        expect(message).toContain('Не удалось разобрать строку подключения');
        // без секретов и путей
        expect(message).not.toContain('://');
      }
    }
  });
});

describe('restoreArgs: аргументы pg_restore (R-D-71)', () => {
  test('--dbname обязателен: без него pg_restore не подключается к БД', () => {
    const args = restoreArgs('C:\\data\\backups\\2026\\database.dump', 'dormitory_db');
    expect(args).toEqual([
      '--clean',
      '--if-exists',
      '--no-owner',
      '--no-privileges',
      '--dbname',
      'dormitory_db',
      'C:\\data\\backups\\2026\\database.dump',
    ]);
    // пароль не попадает в argv (R-D-71)
    expect(args.join(' ')).not.toContain('password');
  });
});
