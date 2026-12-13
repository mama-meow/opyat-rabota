import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Каталог данных приложения — `%LOCALAPPDATA%\DormitoryManagement` (Q-OPS-04/R-D-16). */
export function getDataDir(): string {
  if (process.env.DORMITORY_DATA_DIR) return process.env.DORMITORY_DATA_DIR;
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(base, 'DormitoryManagement');
}

/** Создание каталогов данных при первом запуске (Q-OPS-04/R-D-16). */
export function ensureDataDirs(dataDir: string): void {
  const dirs = [
    dataDir,
    join(dataDir, 'storage'),
    join(dataDir, 'storage', 'room-photos'),
    join(dataDir, 'storage', 'documents'),
    join(dataDir, 'storage', 'backups'),
  ];
  for (const dir of dirs) {
    mkdirSync(dir, { recursive: true });
  }
}

function randomToken(length: number): string {
  const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const bytes = randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function restrictAcl(dir: string): void {
  try {
    execFileSync(
      'icacls',
      [
        dir,
        '/inheritance:r',
        '/grant:r',
        `${process.env.USERNAME || 'Users'}:(OI)(CI)F`,
        '/grant:r',
        'SYSTEM:(OI)(CI)F',
      ],
      { stdio: 'ignore' },
    );
  } catch {
    // ACL — best effort; не блокируем запуск
  }
}

export interface SecretsResult {
  created: boolean;
  path: string;
}

/**
 * Q-SEC-01/R-D-17: при первом запуске генерируются случайный пароль
 * PostgreSQL и JWT-секрет → secrets.env в каталоге данных (вне репозитория),
 * доступ ограничен Windows ACL. Повреждённый файл — понятная ошибка.
 */
export function ensureSecrets(dataDir: string): SecretsResult {
  const file = join(dataDir, 'secrets.env');

  if (existsSync(file)) {
    let content: string;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      throw new Error(
        `Не удалось прочитать файл секретов: ${file}. Проверьте права доступа к файлу.`,
      );
    }
    if (!/^DATABASE_URL=/m.test(content) || !/^JWT_SECRET=/m.test(content)) {
      throw new Error(
        `Файл секретов повреждён (отсутствуют DATABASE_URL или JWT_SECRET): ${file}. ` +
          `Удалите файл и запустите приложение заново для его пересоздания.`,
      );
    }
    return { created: false, path: file };
  }

  const pgPassword = randomToken(24);
  const jwtSecret = randomToken(48);
  // Заглушка до `npm run db:setup`: реальный пароль роли dormitory пишет setup-db
  const databaseUrl = `postgresql://dormitory:${pgPassword}@127.0.0.1:5432/dormitory_db?schema=public`;

  writeFileSync(file, `DATABASE_URL=${databaseUrl}\nJWT_SECRET=${jwtSecret}\n`, {
    encoding: 'ascii',
    mode: 0o600,
  });
  restrictAcl(dataDir);

  return { created: true, path: file };
}

/** Чтение secrets.env для передачи в env дочернего процесса Backend. */
export function readSecrets(dataDir: string): Record<string, string> {
  const file = join(dataDir, 'secrets.env');
  const out: Record<string, string> = {};
  if (!existsSync(file)) return out;
  const content = readFileSync(file, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}
