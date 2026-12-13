import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface BackendEnv {
  port: number;
  host: string;
  databaseUrl: string;
  jwtSecret: string;
  version: string;
}

export function getDataDir(): string {
  if (process.env.DORMITORY_DATA_DIR) return process.env.DORMITORY_DATA_DIR;
  const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  return join(base, 'DormitoryManagement');
}

export function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

function resolveVersion(): string {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  const candidates = [
    join(__dirname, '..', '..', '..', 'package.json'),
    join(__dirname, '..', '..', 'package.json'),
  ];
  for (const p of candidates) {
    try {
      if (existsSync(p)) {
        const pkg = JSON.parse(readFileSync(p, 'utf8')) as { version?: string };
        if (pkg.version) return pkg.version;
      }
    } catch {
      /* игнорируем */
    }
  }
  return '0.0.0';
}

/**
 * Конфигурация Backend: переменные окружения имеют приоритет,
 * далее — файл secrets.env в каталоге данных (Q-SEC-01/R-D-17).
 * Бросает Error с понятным русским сообщением (без stack trace).
 */
export function loadEnv(): BackendEnv {
  const dataDir = getDataDir();
  const secretsFile = join(dataDir, 'secrets.env');

  let fileVars: Record<string, string> = {};
  if (existsSync(secretsFile)) {
    try {
      fileVars = parseEnvFile(readFileSync(secretsFile, 'utf8'));
    } catch {
      throw new Error(
        `Не удалось прочитать файл секретов: ${secretsFile}. Проверьте права доступа к файлу.`,
      );
    }
  }

  const pick = (key: string): string | undefined => process.env[key] || fileVars[key];

  const databaseUrl = pick('DATABASE_URL');
  if (!databaseUrl) {
    throw new Error(
      `Не задана переменная DATABASE_URL. Ожидался файл: ${secretsFile}. ` +
        `Запустите приложение (первый запуск создаёт файл) или выполните «npm run secrets:init».`,
    );
  }

  const jwtSecret = pick('JWT_SECRET');
  if (!jwtSecret) {
    throw new Error(
      `Не задана переменная JWT_SECRET. Ожидался файл: ${secretsFile}. ` +
        `Запустите приложение (первый запуск создаёт файл) или выполните «npm run secrets:init».`,
    );
  }

  const portRaw = process.env.PORT || '3200';
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Некорректный номер порта: ${portRaw}. Ожидается число от 1 до 65535.`);
  }

  const host = process.env.HOST || '127.0.0.1';

  // Prisma читает DATABASE_URL из process.env при создании клиента
  process.env.DATABASE_URL = databaseUrl;
  process.env.JWT_SECRET = jwtSecret;

  return {
    port,
    host,
    databaseUrl,
    jwtSecret,
    version: resolveVersion(),
  };
}
