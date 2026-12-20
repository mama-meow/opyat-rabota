import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Утилиты PostgreSQL для резервного копирования (ТЗ §14): pg_dump -Fc,
 * проверка `pg_restore --list`, pg_restore (процедура восстановления Э9).
 * Общий модуль: Backend (создание/проверка копий) и Electron Main (restore).
 * Ошибки — безопасные: без строк подключения, паролей и путей (R-D-71).
 */

const DUMP_TIMEOUT_MS = 10 * 60 * 1000;
const LIST_TIMEOUT_MS = 60 * 1000;
const RESTORE_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_OUTPUT = 300;

/** Ошибка утилиты с уже безопасным сообщением (без секретов/путей). */
export class BackupToolError extends Error {}

/**
 * Очистка вывода утилит: строки подключения/URL → `<connection>`,
 * абсолютные пути → `<path>`, пробелы схлопываются, длина ≤ 300.
 */
export function sanitizeToolOutput(text: string): string {
  return text
    .replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s'"<>]+/g, '<connection>')
    .replace(/[A-Za-z]:\\[^\s"'<>]+/g, '<path>')
    .replace(/(^|\s)\/[^\s"'<>]+/g, '$1<path>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_OUTPUT);
}

/** Поиск бинарей: PG_BIN_DIR → PATH → типовые каталоги Windows. */
export function resolvePgTool(name: 'pg_dump' | 'pg_restore'): string {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const binDir = process.env.PG_BIN_DIR;
  if (binDir) {
    const candidate = join(binDir, exe);
    if (existsSync(candidate)) return candidate;
  }
  if (process.platform !== 'win32') return name;

  for (const root of ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']) {
    if (!existsSync(root)) continue;
    try {
      const versions = readdirSync(root).sort().reverse();
      for (const version of versions) {
        const candidate = join(root, version, 'bin', exe);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* нет доступа — пробуем PATH */
    }
  }
  return name;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  tool: string,
  args: string[],
  options: { timeout: number; env: NodeJS.ProcessEnv },
): Promise<RunResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      tool,
      args,
      { timeout: options.timeout, maxBuffer: 64 * 1024 * 1024, env: options.env, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const err = error as NodeJS.ErrnoException;
          if (err.code === 'ENOENT') {
            rejectPromise(
              new BackupToolError(
                `Утилита PostgreSQL «${tool}» не найдена. Установите PostgreSQL или задайте PG_BIN_DIR.`,
              ),
            );
            return;
          }
          if (err.code === 'ETIMEDOUT') {
            rejectPromise(new BackupToolError('Превышено время ожидания утилиты PostgreSQL.'));
            return;
          }
          const exitCode = typeof err.code === 'number' ? err.code : 1;
          resolvePromise({
            code: exitCode,
            stdout: String(stdout),
            stderr: String(stderr),
          });
          return;
        }
        resolvePromise({ code: 0, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/**
 * Параметры подключения из строки `postgresql://user:pass@host:port/db`
 * → PG*-переменные окружения (PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE).
 * Пароль остаётся в окружении и не попадает в argv (R-D-71). URL нельзя
 * передавать в PGDATABASE: libpq не разбирает его как строку подключения
 * и pg_dump зависает на запросе пароля (проверено интеграционными тестами).
 */
export function pgEnvFromUrl(url: string): Record<string, string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BackupToolError('Не удалось разобрать строку подключения к базе данных.');
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new BackupToolError('Не удалось разобрать строку подключения к базе данных.');
  }
  const dbname = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!dbname) {
    throw new BackupToolError('Не удалось разобрать строку подключения к базе данных.');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const env: Record<string, string> = { PGHOST: host, PGDATABASE: dbname };
  if (parsed.port) env.PGPORT = parsed.port;
  if (parsed.username) env.PGUSER = decodeURIComponent(parsed.username);
  if (parsed.password) env.PGPASSWORD = decodeURIComponent(parsed.password);
  const sslmode = parsed.searchParams.get('sslmode');
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

/** PG*-окружение для утилит: из DATABASE_URL либо из уже заданного PGDATABASE. */
function pgConnectionEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const url = env.DATABASE_URL;
  if (url) return pgEnvFromUrl(url);
  const legacy = env.PGDATABASE;
  if (!legacy) throw new BackupToolError('Не задана строка подключения к базе данных.');
  return /^postgres(ql)?:\/\//.test(legacy) ? pgEnvFromUrl(legacy) : { PGDATABASE: legacy };
}

/**
 * pg_dump -Fc в файл. Соединение передаётся через PG*-переменные
 * (не через argv — пароль не попадает в список процессов).
 */
export async function dumpDatabase(destFile: string, env: NodeJS.ProcessEnv): Promise<void> {
  const result = await run(resolvePgTool('pg_dump'), ['-Fc', '-f', destFile], {
    timeout: DUMP_TIMEOUT_MS,
    env: { ...env, ...pgConnectionEnv(env) },
  });
  if (result.code !== 0) {
    const detail = sanitizeToolOutput(result.stderr);
    throw new BackupToolError(
      `pg_dump завершился с ошибкой (код ${result.code}).${detail ? ` ${detail}` : ''}`,
    );
  }
}

/** Проверка дампа (ТЗ §14 «проверку результата»): число объектов. */
export async function verifyDump(dumpFile: string, env: NodeJS.ProcessEnv): Promise<number> {
  const result = await run(resolvePgTool('pg_restore'), ['--list', dumpFile], {
    timeout: LIST_TIMEOUT_MS,
    env: { ...env, ...pgConnectionEnv(env) },
  });
  if (result.code !== 0) {
    const detail = sanitizeToolOutput(result.stderr);
    throw new BackupToolError(
      `Проверка дампа не пройдена (код ${result.code}).${detail ? ` ${detail}` : ''}`,
    );
  }
  const objects = result.stdout.split('\n').filter((line) => line.trim() !== '').length;
  if (objects < 1) {
    throw new BackupToolError('Проверка дампа не пройдена: объекты не найдены.');
  }
  return objects;
}

/**
 * Аргументы pg_restore: замена объектов (`--clean --if-exists`), без владения
 * схемами. `--dbname` обязателен: pg_restore без `-d/--dbname` и `-f/--file`
 * не подключается вовсе (PGDATABASE окружения ему недостаточно — проверено
 * прогоном verify:stage9).
 */
export function restoreArgs(dumpFile: string, dbname: string): string[] {
  return ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--dbname', dbname, dumpFile];
}

/**
 * Восстановление БД из дампа (Э9, Electron Main). Соединение — PG*-переменные
 * из строки подключения, имя БД — в argv (пароль не попадает в список процессов).
 */
export async function restoreDatabase(dumpFile: string, env: NodeJS.ProcessEnv): Promise<void> {
  const conn = pgConnectionEnv(env);
  const result = await run(resolvePgTool('pg_restore'), restoreArgs(dumpFile, conn.PGDATABASE), {
    timeout: RESTORE_TIMEOUT_MS,
    env: { ...env, ...conn },
  });
  if (result.code !== 0) {
    const detail = sanitizeToolOutput(result.stderr);
    throw new BackupToolError(
      `pg_restore завершился с ошибкой (код ${result.code}).${detail ? ` ${detail}` : ''}`,
    );
  }
}
