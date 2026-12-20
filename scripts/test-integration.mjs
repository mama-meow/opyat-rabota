/**
 * Интеграционные тесты (Э9, DEVELOPMENT_PLAN): Supertest против AppModule
 * на реальной PostgreSQL.
 *   1. Временная БД dormitory_integration_test: migrate deploy + сид ролей;
 *      расписание бэкапов отключается (иначе catch-up планировщика
 *      запустит AUTO-копию и помешает тестам);
 *   2. Запуск Jest (tests/integration, jest.integration.config.cjs)
 *      на временном DATABASE_URL и временном DORMITORY_DATA_DIR;
 *   3. Уборка: удаление временной БД и каталога данных.
 * Запуск: npm run test:integration
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_integration_test';
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_integration_data');

// ---------- окружение ----------

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
const secretsFile = join(dataDir, 'secrets.env');
if (!existsSync(secretsFile)) {
  console.error(`Нет ${secretsFile} — выполните npm run db:setup`);
  process.exit(1);
}
const secrets = {};
for (const line of readFileSync(secretsFile, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
  const eq = trimmed.indexOf('=');
  secrets[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
}
const databaseUrl = secrets.DATABASE_URL;
if (!databaseUrl) {
  console.error(`В ${secretsFile} нет DATABASE_URL`);
  process.exit(1);
}
const m = databaseUrl.match(/^postgresql:\/\/([^:]+):([^@]+)@([^:/]+):(\d+)\/(\w+)/);
if (!m) {
  console.error('Не удалось разобрать DATABASE_URL');
  process.exit(1);
}
const [, pgRole, pgPass, pgHost, pgPort] = m;

function findPsql() {
  if (process.env.PSQL_PATH) return process.env.PSQL_PATH;
  const candidates = [
    'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe',
    'C:\\Program Files (x86)\\PostgreSQL\\18\\bin\\psql.exe',
    'C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe',
  ];
  for (const p of candidates) if (existsSync(p)) return p;
  throw new Error('psql не найден (укажите PSQL_PATH).');
}
const psql = findPsql();

function prismaCli() {
  const pkgPath = join(root, 'node_modules', 'prisma', 'package.json');
  if (!existsSync(pkgPath)) throw new Error('Не найден пакет prisma — npm install');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.prisma;
  return join(dirname(pkgPath), bin);
}

function run(cmd, args, env = {}) {
  return spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
}

function psqlRun(db, sql) {
  return run(
    psql,
    ['-U', pgRole, '-h', pgHost, '-p', pgPort, '-d', db, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { PGPASSWORD: pgPass },
  );
}

function mustOk(name, r) {
  if (r.status !== 0) {
    console.error(`${name}: ${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().slice(0, 500)}`);
    cleanup();
    process.exit(1);
  }
  console.log(`PASS  ${name}`);
}

function cleanup() {
  psqlRun(
    'postgres',
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`,
  );
  psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`);
  try {
    rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  } catch {
    /* каталог уже удалён */
  }
}

// ---------- 1. Временная БД ----------

console.log('== 1. Временная БД ==');
mustOk(
  'DROP старой временной БД',
  psqlRun(
    'postgres',
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`,
  ),
);
mustOk('DROP DATABASE IF EXISTS', psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
mustOk('CREATE DATABASE', psqlRun('postgres', `CREATE DATABASE ${TEMP_DB};`));

const tempUrl = databaseUrl.replace(/\/(\w+)(\?|$)/, `/${TEMP_DB}$2`);

// ---------- 2. migrate deploy + сид ----------

console.log('== 2. migrate deploy + сид ==');
const deploy = run(process.execPath, [prismaCli(), 'migrate', 'deploy'], { DATABASE_URL: tempUrl });
mustOk('migrate deploy', deploy);
const seed = run(process.execPath, [prismaCli(), 'db', 'seed'], { DATABASE_URL: tempUrl });
mustOk('prisma db seed (роли)', seed);

// Расписание бэкапов выключено: catch-up первого тика не должен
// запускать AUTO-копию во время интеграционных тестов (R-D-69).
mustOk(
  'backup.schedule отключён для тестов',
  psqlRun(
    TEMP_DB,
    `INSERT INTO "Setting" ("key", "value", "description", "updatedAt") ` +
      `VALUES ('backup.schedule', '{"enabled":false,"time":"00:00"}'::jsonb, 'stage9 integration tests', now()) ` +
      `ON CONFLICT ("key") DO UPDATE SET "value" = '{"enabled":false,"time":"00:00"}'::jsonb;`,
  ),
);

// ---------- 3. Jest (tests/integration) ----------

console.log('== 3. Интеграционные тесты (Jest) ==');
const jestBin = join(root, 'node_modules', 'jest', 'bin', 'jest.js');
const jest = spawnSync(
  process.execPath,
  ['--experimental-vm-modules', jestBin, '--config', 'jest.integration.config.cjs'],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...secrets,
      DATABASE_URL: tempUrl,
      JWT_SECRET: secrets.JWT_SECRET || 'dormitory-integration-test-secret',
      DORMITORY_DATA_DIR: TEMP_DATA_DIR,
      APP_VERSION: '0.1.0-stage9-integration',
    },
  },
);

// ---------- 4. Уборка ----------

console.log('== 4. Уборка ==');
cleanup();
console.log('Временная БД и каталог данных удалены.');

process.exit(jest.status ?? 1);
