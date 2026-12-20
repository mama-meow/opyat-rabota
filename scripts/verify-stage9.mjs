/**
 * Этап 9 (DEVELOPMENT_PLAN §Э9, ТЗ §12/§14/§18):
 *   1. Временная БД dormitory_stage9_verify: migrate deploy + сид ролей,
 *      расписание бэкапов включено (00:00) — проверка catch-up при старте;
 *   2. Запуск собранного Backend (порт 3402, тик планировщика 2 с);
 *   3. Сценарии:
 *      — 12 сценариев §18 ТЗ (таблица DEVELOPMENT_PLAN §7);
 *      — настройки API §16.19 (whitelist, валидация, readonly);
 *      — журнал §12: все действия, API_MUTATION=0, deny-list, иммутабельность;
 *      — безопасность: 403 C / 401, ошибки без stack/SQL, секреты вне
 *        Renderer, white-list IPC, Renderer без БД/ФС;
 *      — нагрузочный smoke конкурентных заселений и платежей;
 *      — бэкапы R-D-69…71: catch-up AUTO, create→COMPLETED→list→файлы,
 *        restore-последовательность с реальным pg_restore (дрейф данных →
 *        откат → восстановление, состояние из плана, reconcile строки копии),
 *        delete; аудит BACKUP_* и RESTORE_*;
 *      — запуск интеграционных тестов (npm run test:integration);
 *   4. Остановка Backend, удаление временной БД и каталога.
 * Запуск: npm run verify:stage9
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage9_verify';
const PORT = process.env.STAGE9_PORT || '3402';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage9_data');

// ---------- окружение ----------

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
const secretsFile = join(dataDir, 'secrets.env');
if (!existsSync(secretsFile)) {
  console.error(`Нет ${secretsFile} — выполните npm run db:setup`);
  process.exit(1);
}
if (!existsSync('dist/backend/main.js')) {
  console.error('Нет dist/backend/main.js — выполните npm run build:backend');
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

/** Поиск pg-утилит — как src/shared/pg-tools.ts (PG_BIN_DIR → Program Files). */
function findPgTool(name) {
  const exe = `${name}.exe`;
  if (process.env.PG_BIN_DIR) {
    const candidate = join(process.env.PG_BIN_DIR, exe);
    if (existsSync(candidate)) return candidate;
  }
  for (const base of ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL']) {
    if (!existsSync(base)) continue;
    try {
      const versions = readdirSync(base).sort().reverse();
      for (const version of versions) {
        const candidate = join(base, version, 'bin', exe);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* нет доступа */
    }
  }
  throw new Error(`${name} не найден (укажите PG_BIN_DIR).`);
}

function prismaCli() {
  const pkgPath = join(root, 'node_modules', 'prisma', 'package.json');
  if (!existsSync(pkgPath)) throw new Error('Не найден пакет prisma — npm install');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.prisma;
  return join(dirname(pkgPath), bin);
}

function run(cmd, args, env = {}, options = {}) {
  return spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
}

function psqlRun(db, sql) {
  return run(
    psql,
    ['-U', pgRole, '-h', pgHost, '-p', pgPort, '-d', db, '-v', 'ON_ERROR_STOP=1', '-t', '-A', '-c', sql],
    { PGPASSWORD: pgPass },
  );
}

function scalar(db, sql) {
  const r = psqlRun(db, sql);
  if (r.status !== 0) throw new Error(`scalar-запрос упал: ${r.stderr}`);
  return r.stdout.trim();
}

/** PG*-окружение из URL (зеркало pgEnvFromUrl из src/shared/pg-tools.ts). */
function pgEnvFromUrl(url) {
  const u = new URL(url);
  const env = { PGHOST: u.hostname.replace(/^\[|\]$/g, ''), PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, '')) };
  if (u.port) env.PGPORT = u.port;
  if (u.username) env.PGUSER = decodeURIComponent(u.username);
  if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
  const sslmode = u.searchParams.get('sslmode');
  if (sslmode) env.PGSSLMODE = sslmode;
  return env;
}

// ---------- отчёт ----------

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

function mustOk(name, fn) {
  const r = fn();
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  record(name, r.status === 0, r.status === 0 ? '' : out.slice(0, 300));
  return out;
}

// ---------- HTTP ----------

async function api(method, path, { token, body, idempotencyKey } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  return { status: res.status, body: data, headers: res.headers };
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
  } catch (e) {
    record(name, false, e instanceof Error ? e.message : String(e));
  }
}

function expectStatus(res, expected) {
  if (res.status !== expected) {
    throw new Error(`ожидался HTTP ${expected}, получен ${res.status}: ${JSON.stringify(res.body)?.slice(0, 300)}`);
  }
}

function errorCode(res) {
  return res.body?.error?.code;
}

function expectErrorCode(res, expected, code) {
  if (res.status !== expected || errorCode(res) !== code) {
    throw new Error(
      `ожидался ${expected} ${code}, получен ${res.status} ${errorCode(res)}: ${JSON.stringify(res.body)?.slice(0, 300)}`,
    );
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNKNOWN_ID = '00000000-0000-4000-8000-00000000ffff';

const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const query = (kv) =>
  Object.entries(kv)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/** Долг в центах из строки '1234.56'. */
const cents = (value) => Math.round(Number(value) * 100);

const CHECKIN = '2026-10-01';

// ---------- Backend ----------

let backend = null;
let backendLog = '';

function startBackend() {
  backend = spawn(process.execPath, ['dist/backend/main.js'], {
    env: {
      ...process.env,
      ...secrets,
      DATABASE_URL: tempUrl,
      PORT,
      HOST: '127.0.0.1',
      APP_VERSION: '0.1.0-stage9',
      DORMITORY_DATA_DIR: TEMP_DATA_DIR,
      // тик 2 с: catch-up и проверка «один AUTO в сутки» без долгого ожидания
      DORMITORY_SCHEDULER_TICK_MS: '2000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backend.stdout.on('data', (b) => {
    backendLog += b.toString('utf8');
  });
  backend.stderr.on('data', (b) => {
    backendLog += b.toString('utf8');
  });
  return backend;
}

function killBackend() {
  if (backend && backend.exitCode === null && backend.pid) {
    try {
      spawn('taskkill', ['/pid', String(backend.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
  backend = null;
}

async function waitHealth(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (backend && backend.exitCode !== null) return false;
    try {
      const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await res.json();
      if (body?.data?.db === 'up') return true;
    } catch {
      /* ещё не поднялся */
    }
    await sleep(400);
  }
  return false;
}

// ---------- шаги ----------

let adminToken = '';
let cmdToken = '';
let adminId = '';
let cmdId = '';
const ids = {
  dorm: '',
  floor: '',
  rooms: {},
  students: {},
  tariff: '',
  manualChargeId: '',
  s1PaymentId: '',
};

console.log('== 1. Временная БД ==');
// каталог прошлого прогона мог остаться после аварийного завершения
try {
  rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
} catch {
  /* каталога нет */
}
mustOk('DROP старой временной БД', () =>
  psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`),
);
mustOk('DROP DATABASE IF EXISTS', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
mustOk('CREATE DATABASE', () => psqlRun('postgres', `CREATE DATABASE ${TEMP_DB};`));

const tempUrl = databaseUrl.replace(/\/(\w+)(\?|$)/, `/${TEMP_DB}$2`);

console.log('== 2. migrate deploy + сид ==');
const deploy = run(process.execPath, [prismaCli(), 'migrate', 'deploy'], { DATABASE_URL: tempUrl });
record('migrate deploy', deploy.status === 0, deploy.status === 0 ? '' : `${deploy.stdout}${deploy.stderr}`.slice(0, 400));
const seed = run(process.execPath, [prismaCli(), 'db', 'seed'], { DATABASE_URL: tempUrl });
record('prisma db seed (Role ADMIN/COMMANDANT)', seed.status === 0, seed.status === 0 ? '' : `${seed.stdout}${seed.stderr}`.slice(0, 400));

// Расписание включено на 00:00 — первый тик Backend обязан выполнить
// пропущенный AUTO-запуск (catch-up, R-D-69)
mustOk(
  'backup.schedule включён (catch-up при старте)',
  () =>
    psqlRun(
      TEMP_DB,
      `INSERT INTO "Setting" ("key", "value", "description", "updatedAt") ` +
        `VALUES ('backup.schedule', '{"enabled":true,"time":"00:00"}'::jsonb, 'stage9 verify', now()) ` +
        `ON CONFLICT ("key") DO UPDATE SET "value" = '{"enabled":true,"time":"00:00"}'::jsonb, "updatedAt" = now();`,
    ),
);

console.log('== 3. Запуск Backend ==');
startBackend();
const backendUp = await waitHealth();
record('Backend запущен, db=up', backendUp, backendUp ? '' : `см. лог: ${backendLog.slice(-600)}`);

if (backendUp) {
  console.log('== 4. Первый запуск: админ, комендант, 401 ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp9_admin', password: 'AdminPass123', fullName: 'KP9 Admin' },
    });
    expectStatus(res, 201);
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp9_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp9_cmd', password: 'CmdPass1234', fullName: 'KP9 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    cmdId = created.body.data.id;
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp9_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  await check('id админа для фильтров журнала', async () => {
    const res = await api('GET', '/users?search=kp9_admin', { token: adminToken });
    expectStatus(res, 200);
    const found = (res.body.data ?? []).find((u) => u.username === 'kp9_admin');
    if (!found) throw new Error('админ не найден');
    adminId = found.id;
    if (!UUID_RE.test(adminId)) throw new Error(`adminId=${adminId}`);
  });

  await check('без токена → 401 (чтение и мутации)', async () => {
    for (const [method, path] of [
      ['GET', '/students'],
      ['POST', '/students'],
      ['GET', '/backups'],
      ['POST', '/backups'],
      ['GET', '/settings'],
      ['GET', '/audit-logs'],
    ]) {
      const res = await api(method, path, { body: method === 'POST' ? { lastName: 'X', firstName: 'Y' } : undefined });
      expectErrorCode(res, 401, 'UNAUTHORIZED');
    }
  });

  console.log('== 5. Catch-up авто-бэкапа (R-D-69) ==');
  await check('пропущенный AUTO-запуск выполнен при старте → COMPLETED', async () => {
    const startedAt = Date.now();
    let auto = [];
    while (Date.now() - startedAt < 90_000) {
      const res = await api('GET', '/backups', { token: adminToken });
      expectStatus(res, 200);
      auto = (res.body.data ?? []).filter((b) => b.type === 'AUTO');
      if (auto.length > 0 && auto.every((b) => b.status === 'COMPLETED')) break;
      if (auto.some((b) => b.status === 'FAILED')) {
        throw new Error(`AUTO-копия FAILED: ${auto.find((b) => b.status === 'FAILED').errorMessage}`);
      }
      await sleep(500);
    }
    if (auto.length === 0 || !auto.every((b) => b.status === 'COMPLETED')) {
      throw new Error(`AUTO-копия не завершилась за 90 с: ${JSON.stringify(auto)}`);
    }
    if (!(auto[0].sizeBytes > 0)) throw new Error(`sizeBytes=${auto[0].sizeBytes}`);
  });

  await check('дедупликация: один AUTO-запуск в сутки (3 тика)', async () => {
    await sleep(6500); // ≈3 тика по 2 с
    const res = await api('GET', '/backups', { token: adminToken });
    expectStatus(res, 200);
    const auto = (res.body.data ?? []).filter((b) => b.type === 'AUTO');
    if (auto.length !== 1) throw new Error(`AUTO-копий: ${auto.length}`);
  });

  console.log('== 6. Данные: иерархия, комнаты, студенты ==');
  await check('иерархия: общежитие, этаж, комнаты 101(1) 102(2) 103(2) 104(1) 105(3)', async () => {
    const dorm = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №1', address: 'ул. Университетская, 1' },
    });
    expectStatus(dorm, 201);
    ids.dorm = dorm.body.data.id;

    const building = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: ids.dorm, name: 'Корпус А', status: 'ACTIVE' },
    });
    expectStatus(building, 201);

    const floor = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId: building.body.data.id, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(floor, 201);
    ids.floor = floor.body.data.id;

    for (const [number, capacity] of [
      ['101', 1],
      ['102', 2],
      ['103', 2],
      ['104', 1],
      ['105', 3],
    ]) {
      const room = await api('POST', '/rooms', {
        token: adminToken,
        body: { floorId: ids.floor, number, capacity },
      });
      expectStatus(room, 201);
      ids.rooms[number] = room.body.data.id;
    }
  });

  await check('8 студентов → 201', async () => {
    for (let i = 1; i <= 8; i += 1) {
      const res = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: `Студент${i}`, firstName: `Иван${i}` },
      });
      expectStatus(res, 201);
      ids.students[`s${i}`] = res.body.data.id;
    }
  });

  const S = ids.students;

  console.log('== 7. Сценарии §18 №1–4, №10: заселение и периоды ==');
  await check('№1: нельзя заселить в полностью занятую комнату → 422', async () => {
    const fill = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: S.s1, roomId: ids.rooms['101'], checkInDate: CHECKIN },
    });
    expectStatus(fill, 201);

    const busy = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: S.s2, roomId: ids.rooms['101'], checkInDate: CHECKIN },
    });
    expectErrorCode(busy, 422, 'BUSINESS_RULE_VIOLATION');
  });

  await check('№2: нельзя заселить одного студента в две комнаты → 409', async () => {
    const res = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: S.s1, roomId: ids.rooms['102'], checkInDate: CHECKIN },
    });
    expectErrorCode(res, 409, 'CONFLICT');
  });

  await check('№3: выселение несуществующего → 404 (и заселение несуществующего студента)', async () => {
    const checkout = await api('POST', `/accommodations/${UNKNOWN_ID}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-10-02' },
    });
    expectErrorCode(checkout, 404, 'NOT_FOUND');

    const checkin = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: UNKNOWN_ID, roomId: ids.rooms['102'], checkInDate: CHECKIN },
    });
    expectErrorCode(checkin, 404, 'NOT_FOUND');
  });

  await check('№4: некорректный период → 400 (выселение раньше заселения, заселение в будущее)', async () => {
    const s4in = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: S.s4, roomId: ids.rooms['102'], checkInDate: CHECKIN },
    });
    expectStatus(s4in, 201);

    const badPeriod = await api('POST', `/accommodations/${s4in.body.data.id}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-09-30' }, // раньше check-in
    });
    expectErrorCode(badPeriod, 400, 'VALIDATION_ERROR');

    const future = await api('POST', '/accommodations', {
      token: adminToken,
      body: { studentId: S.s5, roomId: ids.rooms['102'], checkInDate: '2027-01-01' },
    });
    expectErrorCode(future, 400, 'VALIDATION_ERROR');
  });

  await check('№10: переселение сохраняет обе записи (COMPLETED 102 + ACTIVE 103)', async () => {
    const res = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: S.s4, newRoomId: ids.rooms['103'], date: '2026-10-05' },
    });
    expectStatus(res, 201);

    const history = await api('GET', `/students/${S.s4}/accommodations`, { token: adminToken });
    expectStatus(history, 200);
    const rows = history.body.data ?? [];
    if (rows.length !== 2) throw new Error(`записей: ${rows.length}`);
    const statuses = rows.map((r) => r.status).sort();
    if (statuses.join(',') !== 'ACTIVE,COMPLETED') throw new Error(`статусы: ${statuses}`);
    const rooms = rows.map((r) => r.roomNumber).sort();
    if (rooms.join(',') !== '102,103') throw new Error(`комнаты: ${rooms}`);
  });

  console.log('== 8. Сценарии §18 №5–7, №9: финансы ==');
  await check('дефолтный тариф → 201', async () => {
    const res = await api('POST', '/tariffs', {
      token: adminToken,
      body: { name: 'Общежитие (дефолтный)', amount: '3000.00', validFrom: CHECKIN, isDefault: true },
    });
    expectStatus(res, 201);
    ids.tariff = res.body.data.id;
  });

  await check('№5: повторное начисление за период → created=0, без дублей', async () => {
    const first = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 10 },
    });
    expectStatus(first, 200);
    const d1 = first.body.data ?? first.body;
    if (!(d1.created >= 1) || d1.skipped !== 0) throw new Error(`created=${d1.created}, skipped=${d1.skipped}`);

    const second = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 10 },
    });
    expectStatus(second, 200);
    const d2 = second.body.data ?? second.body;
    if (d2.created !== 0 || d2.skipped !== d1.created) {
      throw new Error(`created=${d2.created}, skipped=${d2.skipped}, ожидалось 0/${d1.created}`);
    }
  });

  await check('ручное начисление s1 → 201 (CHARGE_CREATE)', async () => {
    const res = await api('POST', '/charges', {
      token: adminToken,
      body: {
        studentId: S.s1,
        amount: '1500.00',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        reason: 'Ручное начисление (verify Э9)',
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    ids.manualChargeId = res.body.data.id;
  });

  let debtBeforePayment = '0.00';

  await check('№6: частичная оплата уменьшает задолженность ровно на сумму', async () => {
    const before = await api('GET', `/students/${S.s1}/financial-history`, { token: adminToken });
    expectStatus(before, 200);
    debtBeforePayment = before.body.data.debt;

    const payment = await api(
      'POST',
      '/payments',
      {
        token: adminToken,
        body: { studentId: S.s1, amount: '500.00', paymentDate: '2026-10-10', paymentMethod: 'CASH' },
        idempotencyKey: uuid(),
      },
    );
    expectStatus(payment, 201);
    ids.s1PaymentId = payment.body.data.id;

    const after = await api('GET', `/students/${S.s1}/financial-history`, { token: adminToken });
    expectStatus(after, 200);
    const delta = cents(debtBeforePayment) - cents(after.body.data.debt);
    if (delta !== 50000) throw new Error(`снижение долга ${delta / 100} вместо 500.00`);
  });

  await check('№7: архивирование не удаляет платежи (и восстановление работает)', async () => {
    const before = await api('GET', `/students/${S.s2}/payments`, { token: adminToken });
    expectStatus(before, 200);
    const pay = await api(
      'POST',
      '/payments',
      {
        token: adminToken,
        body: { studentId: S.s2, amount: '700.00', paymentDate: '2026-10-11', paymentMethod: 'BANK_TRANSFER' },
        idempotencyKey: uuid(),
      },
    );
    expectStatus(pay, 201);

    const archive = await api('POST', `/students/${S.s2}/archive`, { token: adminToken });
    expectStatus(archive, 200);
    if (archive.body.data.status !== 'ARCHIVED') throw new Error(`status=${archive.body.data.status}`);

    const during = await api('GET', `/students/${S.s2}/payments`, { token: adminToken });
    expectStatus(during, 200);
    const rows = during.body.data ?? [];
    if (!rows.some((r) => r.id === pay.body.data.id)) throw new Error('платёж пропал после архивации');

    const restore = await api('POST', `/students/${S.s2}/restore`, { token: adminToken });
    expectStatus(restore, 200);
    if (restore.body.data.status !== 'ACTIVE') throw new Error(`status=${restore.body.data.status}`);
  });

  await check('№9: отмена ошибочного платежа сохраняет историю; долг возвращается', async () => {
    const cancel = await api('POST', `/payments/${ids.s1PaymentId}/cancel`, {
      token: adminToken,
      body: { reason: 'Ошибочный платёж (verify Э9)' },
    });
    expectStatus(cancel, 200);
    if (cancel.body.data.status !== 'REVERSED') throw new Error(`status=${cancel.body.data.status}`);

    const history = await api('GET', `/students/${S.s1}/financial-history`, { token: adminToken });
    expectStatus(history, 200);
    if (history.body.data.debt !== debtBeforePayment) {
      throw new Error(`долг ${history.body.data.debt} ≠ ${debtBeforePayment} до оплаты`);
    }
    const items = history.body.data.items ?? [];
    if (!items.some((i) => i.kind === 'PAYMENT' && i.id === ids.s1PaymentId)) {
      throw new Error('отменённый платёж отсутствует в истории');
    }

    const list = await api('GET', `/students/${S.s1}/payments`, { token: adminToken });
    expectStatus(list, 200);
    if (!(list.body.data ?? []).some((r) => r.id === ids.s1PaymentId && r.status === 'REVERSED')) {
      throw new Error('платёж не в статусе REVERSED');
    }
  });

  await check('№9: корректировка начисления → 201, долг уменьшается на сумму', async () => {
    const before = await api('GET', `/students/${S.s1}/financial-history`, { token: adminToken });
    expectStatus(before, 200);

    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: S.s1,
        type: 'CHARGE_CORRECTION',
        amount: '100.00',
        chargeId: ids.manualChargeId,
        reason: 'Снижение начисления (verify Э9)',
        adjustmentDate: '2026-11-05',
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);

    const after = await api('GET', `/students/${S.s1}/financial-history`, { token: adminToken });
    expectStatus(after, 200);
    const delta = cents(before.body.data.debt) - cents(after.body.data.debt);
    if (delta !== 10000) throw new Error(`изменение долга ${delta / 100} вместо 100.00`);
    if (!(after.body.data.items ?? []).some((i) => i.kind === 'ADJUSTMENT')) {
      throw new Error('корректировка отсутствует в истории');
    }
  });

  await check('журнал §12: редактирование студента, комнаты, тарифа, пользователя', async () => {
    const student = await api('PATCH', `/students/${S.s1}`, {
      token: adminToken,
      body: { studentGroup: 'БИТ-26-1' },
    });
    expectStatus(student, 200);

    const room = await api('PATCH', `/rooms/${ids.rooms['104']}`, {
      token: adminToken,
      body: { capacity: 1 },
    });
    expectStatus(room, 200);

    const tariff = await api('PATCH', `/tariffs/${ids.tariff}`, {
      token: adminToken,
      body: { amount: '3100.00' },
    });
    expectStatus(tariff, 200);

    const user = await api('PATCH', `/users/${cmdId}`, {
      token: adminToken,
      body: { fullName: 'KP9 Commandant (upd)' },
    });
    expectStatus(user, 200);
  });

  console.log('== 9. Сценарий §18 №8: комендант не администрирует ==');
  await check('C → 403 на админ-операциях (создание, журнал, бэкапы, настройки)', async () => {
    const cases = [
      ['GET', '/users', undefined],
      ['POST', '/users', { username: 'x', password: 'Passw0rd123', fullName: 'X', role: 'COMMANDANT' }],
      ['PATCH', `/users/${cmdId}`, { fullName: 'Hack' }],
      ['GET', '/audit-logs', undefined],
      ['GET', '/backups', undefined],
      ['POST', '/backups', undefined],
      ['DELETE', `/backups/${uuid()}`, undefined],
      ['GET', '/settings', undefined],
      ['PATCH', '/settings/finance.partialMonthPolicy', { value: 'full' }],
      ['POST', '/financial-adjustments', { studentId: S.s1, type: 'WRITE_OFF', amount: '1.00', chargeId: ids.manualChargeId, reason: 'x', adjustmentDate: '2026-11-06' }],
      ['POST', `/students/${S.s1}/archive`, undefined],
    ];
    for (const [method, path, body] of cases) {
      const res = await api(method, path, { token: cmdToken, body });
      expectErrorCode(res, 403, 'FORBIDDEN');
    }
  });

  await check('C читает студентов → 200 (права чтения сохранены)', async () => {
    const res = await api('GET', '/students', { token: cmdToken });
    expectStatus(res, 200);
  });

  console.log('== 10. Настройки (API §16.19) ==');
  await check('GET /settings → 200: только whitelist-ключи', async () => {
    const res = await api('GET', '/settings', { token: adminToken });
    expectStatus(res, 200);
    const keys = (res.body.data ?? []).map((s) => s.key).sort();
    const expected = ['backup.schedule', 'finance.partialMonthPolicy', 'system.maintenance'];
    if (keys.join(',') !== expected.join(',')) throw new Error(`ключи: ${keys}`);
  });

  await check('PATCH валидного значения → 200; невалидного → 400', async () => {
    const bad = await api('PATCH', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'bogus' },
    });
    expectErrorCode(bad, 400, 'VALIDATION_ERROR');

    const full = await api('PATCH', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'full' },
    });
    expectStatus(full, 200);
    if (full.body.data.value !== 'full') throw new Error(`value=${full.body.data.value}`);

    const back = await api('PATCH', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'proportional' },
    });
    expectStatus(back, 200);
  });

  await check('backup.schedule: неверное время/тип → 400; корректное → 200 (R-D-69)', async () => {
    const badTime = await api('PATCH', '/settings/backup.schedule', {
      token: adminToken,
      body: { value: { enabled: true, time: '25:99' } },
    });
    expectErrorCode(badTime, 400, 'VALIDATION_ERROR');

    const badType = await api('PATCH', '/settings/backup.schedule', {
      token: adminToken,
      body: { value: { enabled: 'yes', time: '00:00' } },
    });
    expectErrorCode(badType, 400, 'VALIDATION_ERROR');

    const ok = await api('PATCH', '/settings/backup.schedule', {
      token: adminToken,
      body: { value: { enabled: true, time: '00:00' } },
    });
    expectStatus(ok, 200);
  });

  await check('system.maintenance — readonly → 400; неизвестный ключ → 404; лишнее поле → 400', async () => {
    const readonly = await api('PATCH', '/settings/system.maintenance', {
      token: adminToken,
      body: { value: true },
    });
    expectErrorCode(readonly, 400, 'VALIDATION_ERROR');

    const missing = await api('GET', '/settings/nope', { token: adminToken });
    expectErrorCode(missing, 404, 'NOT_FOUND');
    const missingPatch = await api('PATCH', '/settings/nope', {
      token: adminToken,
      body: { value: 1 },
    });
    expectErrorCode(missingPatch, 404, 'NOT_FOUND');

    const extra = await api('PATCH', '/settings/finance.partialMonthPolicy', {
      token: adminToken,
      body: { value: 'proportional', junk: 1 },
    });
    expectErrorCode(extra, 400, 'VALIDATION_ERROR');
  });

  console.log('== 11. Сценарий §18 №11: превышение вместимости при одновременных операциях ==');
  await check('два параллельных заселения в комнату на 1 место → ровно одно 201', async () => {
    const [a, b] = await Promise.all([
      api('POST', '/accommodations', {
        token: adminToken,
        body: { studentId: S.s5, roomId: ids.rooms['104'], checkInDate: '2026-11-01' },
      }),
      api('POST', '/accommodations', {
        token: adminToken,
        body: { studentId: S.s6, roomId: ids.rooms['104'], checkInDate: '2026-11-01' },
      }),
    ]);
    const created = [a, b].filter((r) => r.status === 201).length;
    const rejected = [a, b].filter((r) => r.status === 422).length;
    if (created !== 1 || rejected !== 1) {
      throw new Error(`201=${created}, 422=${rejected} (${JSON.stringify([a.status, b.status])})`);
    }

    const occupied = await api('GET', `/accommodations?${query({ 'filter[roomId]': ids.rooms['104'], 'filter[status]': 'ACTIVE' })}`, {
      token: adminToken,
    });
    expectStatus(occupied, 200);
    if ((occupied.body.data ?? []).length !== 1) {
      throw new Error(`активных проживаний в 104: ${(occupied.body.data ?? []).length}`);
    }
  });

  console.log('== 12. Сценарий §18 №12: сбой не оставляет частичных финансовых операций ==');
  await check('идемпотентность: повтор платежа → тот же платёж, другое тело → 409', async () => {
    const key = uuid();
    const body = { studentId: S.s4, amount: '300.00', paymentDate: '2026-10-20', paymentMethod: 'CASH' };

    const first = await api('POST', '/payments', { token: adminToken, body, idempotencyKey: key });
    expectStatus(first, 201);
    const paymentId = first.body.data.id;

    const replay = await api('POST', '/payments', { token: adminToken, body, idempotencyKey: key });
    if (![200, 201].includes(replay.status) || replay.body.data.id !== paymentId) {
      throw new Error(`replay → ${replay.status}, id=${replay.body.data?.id}`);
    }

    const conflict = await api('POST', '/payments', {
      token: adminToken,
      body: { ...body, amount: '400.00' },
      idempotencyKey: key,
    });
    expectErrorCode(conflict, 409, 'IDEMPOTENCY_CONFLICT');

    const list = await api('GET', `/payments?${query({ 'filter[studentId]': S.s4 })}`, { token: adminToken });
    expectStatus(list, 200);
    const rows = (list.body.data ?? []).filter((r) => r.id === paymentId);
    if (rows.length !== 1) throw new Error(`платежей с id: ${rows.length}`);
  });

  await check('сбой валидации не создаёт начислений (откат)', async () => {
    const before = await api('GET', `/students/${S.s1}/charges`, { token: adminToken });
    expectStatus(before, 200);

    const bad = await api('POST', '/charges', {
      token: adminToken,
      body: {
        studentId: UNKNOWN_ID,
        amount: '100.00',
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        reason: 'x',
      },
      idempotencyKey: uuid(),
    });
    expectErrorCode(bad, 404, 'NOT_FOUND');

    const after = await api('GET', `/students/${S.s1}/charges`, { token: adminToken });
    expectStatus(after, 200);
    if ((after.body.data ?? []).length !== (before.body.data ?? []).length) {
      throw new Error('количество начислений изменилось после сбоя');
    }
  });

  console.log('== 13. Выселение (аудит ACCOMMODATION_CHECK_OUT) ==');
  await check('выселение из 104 → 200 (COMPLETED)', async () => {
    const list = await api('GET', `/accommodations?${query({ 'filter[roomId]': ids.rooms['104'], 'filter[status]': 'ACTIVE' })}`, {
      token: adminToken,
    });
    expectStatus(list, 200);
    const acc = (list.body.data ?? [])[0];
    if (!acc) throw new Error('активное проживание в 104 не найдено');
    const res = await api('POST', `/accommodations/${acc.id}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-11-15' },
    });
    expectStatus(res, 200);
    if (res.body.data.status !== 'COMPLETED') throw new Error(`status=${res.body.data.status}`);
  });

  console.log('== 14. Нагрузочный smoke: конкурентные заселения и платежи ==');
  const winners = [];
  await check('6 параллельных заселений в комнату на 3 места → ровно 3 × 201', async () => {
    const fresh = [];
    for (let i = 9; i <= 14; i += 1) {
      const res = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: `Студент${i}`, firstName: `Иван${i}` },
      });
      expectStatus(res, 201);
      fresh.push(res.body.data.id);
    }

    const results = await Promise.all(
      fresh.map((studentId) =>
        api('POST', '/accommodations', {
          token: adminToken,
          body: { studentId, roomId: ids.rooms['105'], checkInDate: '2026-11-01' },
        }),
      ),
    );
    const created = results.filter((r) => r.status === 201).length;
    const rejected = results.filter((r) => r.status === 422).length;
    const serverErrors = results.filter((r) => r.status >= 500).length;
    if (serverErrors > 0) throw new Error(`серверных ошибок: ${serverErrors}`);
    if (created !== 3 || rejected !== 3) throw new Error(`201=${created}, 422=${rejected}`);

    const list = await api('GET', `/accommodations?${query({ 'filter[roomId]': ids.rooms['105'], 'filter[status]': 'ACTIVE' })}`, {
      token: adminToken,
    });
    expectStatus(list, 200);
    for (const row of list.body.data ?? []) winners.push(row.studentId ?? row.id);
    if (winners.length !== 3) throw new Error(`победителей: ${winners.length}`);
  });

  await check('параллельные начисления и платежи победителям → 3 × 201, по одному платежу', async () => {
    if (winners.length !== 3) throw new Error('нет победителей (предыдущий шаг)');
    // studentId из списка проживаний
    const list = await api('GET', `/accommodations?${query({ 'filter[roomId]': ids.rooms['105'], 'filter[status]': 'ACTIVE' })}`, {
      token: adminToken,
    });
    expectStatus(list, 200);
    const studentIds = (list.body.data ?? []).map((r) => r.studentId);
    if (studentIds.some((id) => !id)) throw new Error('в списке проживаний нет studentId');

    const charges = await Promise.all(
      studentIds.map((studentId) =>
        api('POST', '/charges', {
          token: adminToken,
          body: {
            studentId,
            amount: '2000.00',
            periodStart: '2026-11-01',
            periodEnd: '2026-11-30',
            reason: 'Smoke-начисление (verify Э9)',
          },
          idempotencyKey: uuid(),
        }),
      ),
    );
    if (charges.some((r) => r.status !== 201)) {
      throw new Error(`charges: ${charges.map((r) => r.status)}`);
    }

    const payments = await Promise.all(
      studentIds.map((studentId) =>
        api('POST', '/payments', {
          token: adminToken,
          body: { studentId, amount: '500.00', paymentDate: '2026-11-20', paymentMethod: 'CASH' },
          idempotencyKey: uuid(),
        }),
      ),
    );
    if (payments.some((r) => r.status !== 201)) {
      throw new Error(`payments: ${payments.map((r) => r.status)}`);
    }

    for (const studentId of studentIds) {
      const rows = await api('GET', `/payments?${query({ 'filter[studentId]': studentId })}`, { token: adminToken });
      expectStatus(rows, 200);
      if ((rows.body.data ?? []).length !== 1) {
        throw new Error(`платежей у ${studentId}: ${(rows.body.data ?? []).length}`);
      }
    }
  });

  console.log('== 15. Журнал действий (ТЗ §12): полнота, deny-list, иммутабельность ==');
  const REQUIRED_ACTIONS = [
    'SETUP_FIRST_ADMIN',
    'USER_CREATE',
    'USER_UPDATE',
    'STUDENT_CREATE',
    'STUDENT_UPDATE',
    'STUDENT_ARCHIVE',
    'STUDENT_RESTORE',
    'ACCOMMODATION_CHECK_IN',
    'ACCOMMODATION_CHECK_OUT',
    'ACCOMMODATION_RELOCATE',
    'ROOM_CREATE',
    'ROOM_UPDATE',
    'CHARGE_CREATE',
    'CHARGE_AUTO_GENERATE',
    'PAYMENT_REGISTER',
    'PAYMENT_CANCEL',
    'ADJUSTMENT_CREATE',
    'TARIFF_CREATE',
    'TARIFF_UPDATE',
    'SETTINGS_UPDATE',
  ];

  await check('все действия §12 зафиксированы в журнале', async () => {
    const missing = [];
    for (const action of REQUIRED_ACTIONS) {
      const res = await api('GET', `/audit-logs?${query({ 'filter[action]': action, limit: 1 })}`, {
        token: adminToken,
      });
      if (res.status !== 200 || !(res.body.meta?.total >= 1)) {
        missing.push(`${action}(${res.status}:${res.body?.meta?.total ?? '-'})`);
      }
    }
    if (missing.length > 0) throw new Error(`нет событий: ${missing.join(', ')}`);
  });

  await check('страховка API_MUTATION = 0 (каждая мутация аудирована вручную)', async () => {
    const res = await api('GET', `/audit-logs?${query({ 'filter[action]': 'API_MUTATION', limit: 1 })}`, {
      token: adminToken,
    });
    expectStatus(res, 200);
    if (res.body.meta.total !== 0) throw new Error(`API_MUTATION=${res.body.meta.total}`);
  });

  await check('deny-list: пароли/секреты не попадают в снимки значений', async () => {
    const secretKey = /password|secret|jwt|token/i;
    const bcrypt = /^\$2[aby]\$/;
    let scanned = 0;
    for (let page = 1; page <= 10; page += 1) {
      const res = await api('GET', `/audit-logs?${query({ page, limit: 100 })}`, { token: adminToken });
      expectStatus(res, 200);
      const rows = res.body.data ?? [];
      for (const row of rows) {
        scanned += 1;
        for (const snapshot of [row.previousValues, row.newValues]) {
          if (snapshot === null || snapshot === undefined) continue;
          const stack = [snapshot];
          while (stack.length > 0) {
            const value = stack.pop();
            if (Array.isArray(value)) {
              stack.push(...value);
            } else if (value !== null && typeof value === 'object') {
              for (const [key, child] of Object.entries(value)) {
                if (secretKey.test(key)) throw new Error(`секретный ключ «${key}» в событии ${row.action}`);
                stack.push(child);
              }
            } else if (typeof value === 'string' && bcrypt.test(value)) {
              throw new Error(`хеш пароля в событии ${row.action}`);
            }
          }
        }
      }
      if (page * 100 >= res.body.meta.total) break;
    }
    if (scanned < 10) throw new Error(`просканировано событий: ${scanned}`);
  });

  await check('иммутабельность: изменение/удаление журнала через API невозможно → 404', async () => {
    const id = uuid();
    for (const [method, path] of [
      ['DELETE', `/audit-logs/${id}`],
      ['PATCH', `/audit-logs/${id}`],
      ['PUT', `/audit-logs/${id}`],
      ['DELETE', '/audit-logs'],
      ['POST', '/audit-logs'],
    ]) {
      const res = await api(method, path, { token: adminToken, body: method === 'POST' ? {} : undefined });
      if (res.status !== 404) throw new Error(`${method} ${path} → ${res.status}`);
    }
  });

  await check('валидация дат и пагинации журнала → 400; фильтр по пользователю', async () => {
    for (const qs of ['dateFrom=31.12.2026', 'dateTo=2026-13-99', 'limit=0', 'page=abc', 'filter.action=X']) {
      const res = await api('GET', `/audit-logs?${qs}`, { token: adminToken });
      expectErrorCode(res, 400, 'VALIDATION_ERROR');
    }

    const byUser = await api('GET', `/audit-logs?${query({ 'filter[userId]': adminId, limit: 100 })}`, {
      token: adminToken,
    });
    expectStatus(byUser, 200);
    if (!(byUser.body.meta.total >= 1)) throw new Error('событий админа нет');
    for (const row of byUser.body.data ?? []) {
      if (row.user?.id !== adminId) throw new Error(`чужое событие: ${row.action}`);
    }

    const page2 = await api('GET', `/audit-logs?${query({ page: 2, limit: 5 })}`, { token: adminToken });
    expectStatus(page2, 200);
    if (page2.body.meta.page !== 2 || (page2.body.data ?? []).length > 5) {
      throw new Error(`page=${page2.body.meta.page}, rows=${(page2.body.data ?? []).length}`);
    }
  });

  console.log('== 16. Безопасность: ошибки без stack/SQL, секреты вне Renderer ==');
  await check('тела ошибок 400/401/403/404/409/422 — без stack, SQL и путей', async () => {
    const cases = [
      await api('GET', '/audit-logs?dateFrom=31.12.2026', { token: adminToken }),
      await api('GET', '/students'),
      await api('GET', '/audit-logs', { token: cmdToken }),
      await api('GET', '/settings/nope', { token: adminToken }),
      await api('POST', '/accommodations', {
        token: adminToken,
        body: { studentId: S.s1, roomId: ids.rooms['102'], checkInDate: CHECKIN },
      }),
      await api('POST', '/accommodations', {
        token: adminToken,
        body: { studentId: S.s2, roomId: ids.rooms['101'], checkInDate: CHECKIN },
      }),
    ];
    const forbidden = ['stack', 'SELECT ', 'INSERT INTO', 'node_modules', '.ts:'];
    for (const res of cases) {
      if (res.status < 400 || res.status >= 500) throw new Error(`не ошибка: ${res.status}`);
      const text = JSON.stringify(res.body ?? {});
      for (const needle of forbidden) {
        if (text.includes(needle)) throw new Error(`в ответе ${res.status} есть «${needle}»: ${text.slice(0, 200)}`);
      }
    }
  });

  function walkFiles(dir, out = []) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkFiles(full, out);
      else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  await check('секреты вне Renderer: нет secrets.env/DATABASE_URL/JWT_SECRET во frontend и preload', async () => {
    const files = [...walkFiles(join(root, 'src', 'frontend')), join(root, 'electron', 'preload.ts')];
    const forbidden = ['secrets.env', 'DATABASE_URL', 'JWT_SECRET'];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const needle of forbidden) {
        if (content.includes(needle)) {
          throw new Error(`${file.replace(root + '\\', '')}: содержит «${needle}»`);
        }
      }
    }
  });

  await check('Renderer без БД/ФС/Electron: нет импортов pg, prisma, node:fs, electron', async () => {
    const banned = [
      /from ['"]pg['"]/,
      /from ['"]@prisma\/client['"]/,
      /from ['"]node:fs/,
      /from ['"]node:child_process/,
      /from ['"]electron['"]/,
    ];
    for (const file of walkFiles(join(root, 'src', 'frontend'))) {
      const content = readFileSync(file, 'utf8');
      for (const re of banned) {
        if (re.test(content)) throw new Error(`${file.replace(root + '\\', '')}: импорт нарушает изоляцию Renderer`);
      }
    }
  });

  await check('секреты вне репозитория: .gitignore и отсутствие файлов в корне', async () => {
    const gitignore = readFileSync(join(root, '.gitignore'), 'utf8');
    if (!gitignore.includes('secrets.env') || !gitignore.includes('.env')) {
      throw new Error('.gitignore не покрывает secrets.env/.env');
    }
    if (existsSync(join(root, 'secrets.env')) || existsSync(join(root, '.env'))) {
      throw new Error('в корне репозитория лежит файл секретов');
    }
  });

  await check('IPC restore — white-list (UUID + локальный режим), preload с литеральными каналами', async () => {
    const backupsIpc = readFileSync(join(root, 'electron', 'ipc', 'backups.ts'), 'utf8');
    for (const needle of ['backups:restore', 'UUID_RE', 'backendMode']) {
      if (!backupsIpc.includes(needle)) throw new Error(`backups.ts: нет ${needle}`);
    }
    const preload = readFileSync(join(root, 'electron', 'preload.ts'), 'utf8');
    const invokes = (preload.match(/ipcRenderer\.invoke\(/g) ?? []).length;
    const literalInvokes = (preload.match(/ipcRenderer\.invoke\('/g) ?? []).length;
    if (invokes === 0 || invokes !== literalInvokes) {
      throw new Error(`invoke с динамическим каналом: ${invokes - literalInvokes}`);
    }
    if (!preload.includes("restore: (backupId: string)")) throw new Error('preload: нет backups.restore');
  });

  await check('отчёты экспортируются через IPC (Renderer не трогает ФС)', async () => {
    const reports = readFileSync(join(root, 'src', 'frontend', 'services', 'reports.ts'), 'utf8');
    if (!reports.includes('window.dormitoryApi.files.exportReport')) {
      throw new Error('reports.ts: нет window.dormitoryApi.files.exportReport');
    }
    if (/from ['"](node:fs|node:child_process|pg|electron)['"]/.test(reports)) {
      throw new Error('reports.ts: импорт вне белого списка Renderer');
    }
  });

  await check('маршруты /audit и /settings подключены (UI Э9)', async () => {
    const router = readFileSync(join(root, 'src', 'frontend', 'app', 'router.tsx'), 'utf8');
    if (!router.includes('/audit') || !router.includes('/settings')) {
      throw new Error('router.tsx: нет маршрутов /audit или /settings');
    }
    for (const rel of [
      'src/frontend/pages/Audit/AuditPage.tsx',
      'src/frontend/pages/Settings/SettingsPage.tsx',
      'src/frontend/services/audit.ts',
      'src/frontend/services/backups.ts',
      'src/frontend/services/settings.ts',
    ]) {
      if (!existsSync(join(root, rel))) throw new Error(`нет ${rel}`);
    }
  });

  console.log('== 17. Бэкапы: create → COMPLETED → list → файлы (R-D-71) ==');
  let backupId = '';

  await check('POST /backups → 201 RUNNING; polling → COMPLETED с размером', async () => {
    const created = await api('POST', '/backups', { token: adminToken });
    expectStatus(created, 201);
    backupId = created.body.data.id;
    if (created.body.data.status !== 'RUNNING') throw new Error(`status=${created.body.data.status}`);
    if (!UUID_RE.test(backupId)) throw new Error(`id=${backupId}`);

    const startedAt = Date.now();
    let item = null;
    while (Date.now() - startedAt < 120_000) {
      const res = await api('GET', `/backups/${backupId}`, { token: adminToken });
      expectStatus(res, 200);
      item = res.body.data;
      if (item.status === 'COMPLETED') break;
      if (item.status === 'FAILED') throw new Error(`FAILED: ${item.errorMessage}`);
      await sleep(500);
    }
    if (item?.status !== 'COMPLETED') throw new Error(`статус: ${item?.status}`);
    if (!(item.sizeBytes > 0)) throw new Error(`sizeBytes=${item.sizeBytes}`);
    if (!item.finishedAt) throw new Error('нет finishedAt');
    if (item.errorMessage) throw new Error(`errorMessage=${item.errorMessage}`);
  });

  await check('GET /backups: список содержит копию (MANUAL, hasFile)', async () => {
    const res = await api('GET', '/backups', { token: adminToken });
    expectStatus(res, 200);
    const item = (res.body.data ?? []).find((b) => b.id === backupId);
    if (!item) throw new Error('копия не найдена в списке');
    if (item.type !== 'MANUAL' || !item.hasFile) throw new Error(`type=${item.type}, hasFile=${item.hasFile}`);
  });

  await check('файлы копии на диске: database.dump + manifest.json', async () => {
    const dirName = scalar(TEMP_DB, `SELECT "filePath" FROM "Backup" WHERE id='${backupId}';`);
    if (!dirName) throw new Error('filePath пуст');
    const dir = join(TEMP_DATA_DIR, 'backups', dirName);
    for (const file of ['database.dump', 'manifest.json']) {
      const st = statSync(join(dir, file));
      if (st.size <= 0) throw new Error(`${file}: размер ${st.size}`);
    }
  });

  console.log('== 18. Restore: prepare → реальный pg_restore → complete (R-D-71) ==');
  await check('prepare → 202 RESTORING, maintenance=true, мутации 422, чтение и вход разрешены', async () => {
    const res = await api('POST', `/backups/${backupId}/restore`, { token: adminToken });
    expectStatus(res, 202);
    if (res.body.data.status !== 'RESTORING') throw new Error(`status=${res.body.data.status}`);

    const maintenance = await api('GET', '/settings/system.maintenance', { token: adminToken });
    expectStatus(maintenance, 200);
    if (maintenance.body.data.value !== true) throw new Error(`maintenance=${maintenance.body.data.value}`);

    const blocked = await api('POST', '/students', {
      token: adminToken,
      body: { lastName: 'Блок', firstName: 'Режим' },
    });
    expectErrorCode(blocked, 422, 'BUSINESS_RULE_VIOLATION');

    const read = await api('GET', '/students', { token: adminToken });
    expectStatus(read, 200);

    const login = await api('POST', '/auth/login', {
      body: { username: 'kp9_admin', password: 'AdminPass123' },
    });
    expectStatus(login, 200);

    const again = await api('POST', `/backups/${backupId}/restore`, { token: adminToken });
    expectErrorCode(again, 422, 'BUSINESS_RULE_VIOLATION');

    // RESTORE_PREPARE пишется до pg_restore — фиксируем до отката журнала
    const audit = await api('GET', `/audit-logs?${query({ 'filter[action]': 'RESTORE_PREPARE', limit: 1 })}`, {
      token: adminToken,
    });
    expectStatus(audit, 200);
    if (!(audit.body.meta.total >= 1)) throw new Error('RESTORE_PREPARE не записан');
  });

  let chargeCountBeforeDrift = 0;

  await check('дрейф: удаление начисления из живой БД (данные должны вернуться)', async () => {
    const before = await api('GET', `/students/${S.s1}/charges`, { token: adminToken });
    expectStatus(before, 200);
    chargeCountBeforeDrift = (before.body.data ?? []).length;
    if (!chargeCountBeforeDrift) throw new Error('начислений s1 нет');

    // сначала ссылки на начисление (FK RESTRICT), затем само начисление
    const r1 = psqlRun(
      TEMP_DB,
      `DELETE FROM finance."PaymentAllocation" WHERE "chargeId"='${ids.manualChargeId}';`,
    );
    if (r1.status !== 0) throw new Error(`DELETE allocation упал: ${r1.stderr}`);
    const r2 = psqlRun(
      TEMP_DB,
      `DELETE FROM finance."FinancialAdjustment" WHERE "chargeId"='${ids.manualChargeId}';`,
    );
    if (r2.status !== 0) throw new Error(`DELETE adjustment упал: ${r2.stderr}`);
    const r = psqlRun(TEMP_DB, `DELETE FROM finance."Charge" WHERE id='${ids.manualChargeId}';`);
    if (r.status !== 0) throw new Error(`DELETE упал: ${r.stderr}`);
    const left = scalar(TEMP_DB, `SELECT count(*) FROM finance."Charge" WHERE id='${ids.manualChargeId}';`);
    if (left !== '0') throw new Error(`строка осталась: ${left}`);
  });

  // реальное восстановление (шаг Electron-процедуры): стоп → pg_restore → старт
  killBackend();
  await sleep(800);

  await check('pg_restore из дампа → exit 0 (зеркало src/shared/pg-tools.ts)', async () => {
    const dirName = scalar(TEMP_DB, `SELECT "filePath" FROM "Backup" WHERE id='${backupId}';`);
    const dumpPath = join(TEMP_DATA_DIR, 'backups', dirName, 'database.dump');
    const r = run(
      findPgTool('pg_restore'),
      ['--clean', '--if-exists', '--no-owner', '--no-privileges', '--dbname', TEMP_DB, dumpPath],
      { ...pgEnvFromUrl(tempUrl) },
      { timeout: 300_000 },
    );
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    if (r.status !== 0) throw new Error(`pg_restore → ${r.status}: ${out.slice(0, 300)}`);
  });

  startBackend();
  const backUp = await waitHealth();
  record('Backend перезапущен после restore', backUp, backUp ? '' : `см. лог: ${backendLog.slice(-600)}`);

  if (backUp) {
    await check('данные восстановлены: удалённое начисление вернулось', async () => {
      const rows = scalar(TEMP_DB, `SELECT count(*) FROM finance."Charge" WHERE id='${ids.manualChargeId}';`);
      if (rows !== '1') throw new Error(`в БД строк: ${rows}`);
      const res = await api('GET', `/students/${S.s1}/charges`, { token: adminToken });
      expectStatus(res, 200);
      if ((res.body.data ?? []).length !== chargeCountBeforeDrift) {
        throw new Error(`начислений: ${(res.body.data ?? []).length}, ожидалось ${chargeCountBeforeDrift}`);
      }
    });

    await check('состояние restore пережило откат и рестарт: maintenance=true (из плана)', async () => {
      const maintenance = await api('GET', '/settings/system.maintenance', { token: adminToken });
      expectStatus(maintenance, 200);
      if (maintenance.body.data.value !== true) throw new Error(`maintenance=${maintenance.body.data.value}`);
      const blocked = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: 'Блок2', firstName: 'Режим' },
      });
      expectErrorCode(blocked, 422, 'BUSINESS_RULE_VIOLATION');
    });

    await check('каталог копий откатился в RUNNING до complete (доказательство отката)', async () => {
      const res = await api('GET', `/backups/${backupId}`, { token: adminToken });
      expectStatus(res, 200);
      if (res.body.data.status !== 'RUNNING') throw new Error(`status=${res.body.data.status}`);
    });

    await check('complete → 200 RESTORED, maintenance снят, запись снова разрешена', async () => {
      const res = await api('POST', `/backups/${backupId}/restore/complete`, { token: adminToken });
      expectStatus(res, 200);
      if (res.body.data.status !== 'RESTORED') throw new Error(`status=${res.body.data.status}`);

      const maintenance = await api('GET', '/settings/system.maintenance', { token: adminToken });
      expectStatus(maintenance, 200);
      if (maintenance.body.data.value !== false) throw new Error(`maintenance=${maintenance.body.data.value}`);

      const unblocked = await api('PATCH', '/settings/finance.partialMonthPolicy', {
        token: adminToken,
        body: { value: 'proportional' },
      });
      expectStatus(unblocked, 200);

      const again = await api('POST', `/backups/${backupId}/restore/complete`, { token: adminToken });
      expectErrorCode(again, 422, 'BUSINESS_RULE_VIOLATION');
    });

    await check('reconcile: строка копии согласована с диском → COMPLETED, удаление работает', async () => {
      const res = await api('GET', `/backups/${backupId}`, { token: adminToken });
      expectStatus(res, 200);
      if (res.body.data.status !== 'COMPLETED') throw new Error(`status=${res.body.data.status}`);
      if (!(res.body.data.sizeBytes > 0)) throw new Error(`sizeBytes=${res.body.data.sizeBytes}`);

      const dirName = scalar(TEMP_DB, `SELECT "filePath" FROM "Backup" WHERE id='${backupId}';`);
      const del = await api('DELETE', `/backups/${backupId}`, { token: adminToken });
      expectStatus(del, 200);
      if (existsSync(join(TEMP_DATA_DIR, 'backups', dirName))) throw new Error('каталог копии не удалён');

      const again = await api('DELETE', `/backups/${backupId}`, { token: adminToken });
      expectErrorCode(again, 404, 'NOT_FOUND');
    });

    await check('аудит: BACKUP_CREATE/DELETE и RESTORE_COMPLETE записаны; API_MUTATION=0', async () => {
      for (const action of ['BACKUP_CREATE', 'BACKUP_DELETE', 'RESTORE_COMPLETE']) {
        const res = await api('GET', `/audit-logs?${query({ 'filter[action]': action, limit: 1 })}`, {
          token: adminToken,
        });
        expectStatus(res, 200);
        if (!(res.body.meta.total >= 1)) throw new Error(`${action}=${res.body.meta.total}`);
      }
      const mutation = await api('GET', `/audit-logs?${query({ 'filter[action]': 'API_MUTATION', limit: 1 })}`, {
        token: adminToken,
      });
      expectStatus(mutation, 200);
      if (mutation.body.meta.total !== 0) throw new Error(`API_MUTATION=${mutation.body.meta.total}`);
    });
  }

  console.log('== 19. Интеграционные тесты ==');
  await check('npm run test:integration → все тесты зелёные', () => {
    const r = run(process.execPath, ['scripts/test-integration.mjs'], {}, { timeout: 420_000 });
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    if (r.status !== 0) {
      const failed = out
        .split(/\r?\n/)
        .filter((line) => line.startsWith('FAIL') || line.includes('Tests:'))
        .slice(-15)
        .join(' | ');
      throw new Error(`exit=${r.status}: ${failed || out.slice(-400)}`);
    }
    const summary = out.split(/\r?\n/).find((line) => line.includes('Tests:')) ?? '';
    return summary.trim();
  });
}

// ---------- уборка ----------

console.log('== 20. Уборка ==');
killBackend();
await sleep(500);
psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`);
mustOk('DROP временной БД', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
try {
  rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  record('временный каталог данных удалён', true);
} catch (e) {
  record('временный каталог данных удалён', false, String(e));
}

// ---------- итог ----------

const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок пройдено.`);
if (failed.length > 0) {
  console.log('Провалены:');
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
  if (backendLog) console.log(`Лог Backend (последние 1200 символов):\n${backendLog.slice(-1200)}`);
  process.exit(1);
}
console.log('Этап 9 (Э9): журнал, бэкап/restore, безопасность и 12 сценариев §18 работают.');
