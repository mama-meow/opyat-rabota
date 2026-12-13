/**
 * Одноразовая настройка PostgreSQL для приложения (Q-OPS-01/R-D-14, Q-SEC-01/R-D-17):
 *   1. роль `dormitory` со случайным паролем (суперпользовательский пароль не сохраняется);
 *   2. БД `dormitory_db` (владелец — dormitory);
 *   3. secrets.env: DATABASE_URL с ролью dormitory + случайный JWT_SECRET.
 *
 * Суперпользовательский пароль: переменная DORMITORY_PG_PASSWORD или интерактивный ввод.
 * Запуск: DORMITORY_PG_PASSWORD=... npm run db:setup
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { ensureDataDirs, getDataDir } from '../electron/secrets';

const PG_HOST = '127.0.0.1';
const PG_PORT = '5432';
const DB_NAME = 'dormitory_db';
const ROLE_NAME = 'dormitory';

function randomToken(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) out += chars[bytes[i] % chars.length];
  return out;
}

function findPsql(): string {
  if (process.env.PSQL_PATH) return process.env.PSQL_PATH;
  const candidates = [
    'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe',
    'C:\\Program Files (x86)\\PostgreSQL\\18\\bin\\psql.exe',
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  try {
    const out = execFileSync('where', ['psql'], { encoding: 'utf8' });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    if (first) return first;
  } catch {
    /* нет в PATH */
  }
  throw new Error(
    'Не найден psql. Установите PostgreSQL 18 (официальный установщик) или задайте PSQL_PATH.',
  );
}

function psqlRun(psql: string, superPass: string, sql: string): string {
  try {
    return execFileSync(
      psql,
      [
        '-U', 'postgres',
        '-h', PG_HOST,
        '-p', PG_PORT,
        '-d', 'postgres',
        '-v', 'ON_ERROR_STOP=1',
        '-w',
        '-t', '-A',
        '-c', sql,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, PGPASSWORD: superPass },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
  } catch (e) {
    const err = e as { stderr?: string; message?: string };
    const detail = (err.stderr || err.message || '').trim();
    if (/password authentication failed|pg_hba/i.test(detail)) {
      throw new Error('Неверный пароль суперпользователя postgres.');
    }
    if (/could not connect|Connection refused|timed out/i.test(detail)) {
      throw new Error(
        'PostgreSQL недоступен на 127.0.0.1:5432. Запустите службу PostgreSQL ' +
          '(Q-OPS-01) и повторите.',
      );
    }
    throw new Error(detail || 'Ошибка выполнения SQL в psql.');
  }
}

async function readSuperPassword(): Promise<string> {
  const fromEnv = process.env.DORMITORY_PG_PASSWORD;
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) {
    throw new Error(
      'Не задан DORMITORY_PG_PASSWORD. Запустите с переменной окружения ' +
        'или из интерактивного терминала.',
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question('Пароль суперпользователя postgres: ')).trim();
  } finally {
    rl.close();
  }
}

function writeSecrets(databaseUrl: string): string {
  const dataDir = getDataDir();
  ensureDataDirs(dataDir);
  const file = join(dataDir, 'secrets.env');

  let jwtSecret = randomToken(48);
  if (existsSync(file)) {
    const content = readFileSync(file, 'utf8');
    const existingJwt = /^JWT_SECRET=(.+)$/m.exec(content);
    if (existingJwt) jwtSecret = existingJwt[1].trim();
  }

  writeFileSync(file, `DATABASE_URL=${databaseUrl}\nJWT_SECRET=${jwtSecret}\n`, {
    encoding: 'ascii',
    mode: 0o600,
  });
  return file;
}

async function main(): Promise<void> {
  const superPass = await readSuperPassword();
  const psql = findPsql();

  const roleExists = psqlRun(
    psql,
    superPass,
    `SELECT 1 FROM pg_roles WHERE rolname = '${ROLE_NAME}'`,
  );
  const rolePass = randomToken(24);
  if (roleExists === '1') {
    psqlRun(psql, superPass, `ALTER ROLE ${ROLE_NAME} WITH LOGIN PASSWORD '${rolePass}' CREATEDB`);
  } else {
    psqlRun(psql, superPass, `CREATE ROLE ${ROLE_NAME} WITH LOGIN PASSWORD '${rolePass}' CREATEDB`);
  }

  const dbExists = psqlRun(
    psql,
    superPass,
    `SELECT 1 FROM pg_database WHERE datname = '${DB_NAME}'`,
  );
  if (dbExists !== '1') {
    psqlRun(psql, superPass, `CREATE DATABASE ${DB_NAME} OWNER ${ROLE_NAME}`);
  }

  const databaseUrl = `postgresql://${ROLE_NAME}:${rolePass}@${PG_HOST}:${PG_PORT}/${DB_NAME}?schema=public`;
  const secretsFile = writeSecrets(databaseUrl);

  console.log(`PostgreSQL: роль ${ROLE_NAME} и БД ${DB_NAME} готовы.`);
  console.log(`Файл секретов: ${secretsFile}`);
  console.log('Пароли не отображаются и в репозиторий не попадают (Q-SEC-01).');
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
