/**
 * Этап 8 (DEVELOPMENT_PLAN §Э8): Dashboard и отчёты —
 *   1. Временная БД dormitory_stage8_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3401)
 *      и временном DORMITORY_DATA_DIR;
 *   3. Сценарии:
 *      — данные: иерархия, 4 студента, заселения/выселение/переселение/архив,
 *        тариф + генерация начислений + платёж;
 *      — Dashboard §11: 7 карточек, 4 графика, recent (ТЗ §11, API §16.15),
 *        права A/C, 401/400;
 *      — Отчёты §10 (API §16.16): предпросмотр всех 17 типов (количества,
 *        итоги Decimal), матрица прав R-D-66 (C → 403), валидация (400);
 *      — Экспорт (R-D-67/68): PDF (%PDF, внедрённый шрифт Roboto),
 *        XLSX (read-back: заголовки, типы, автофильтр, итоги), фильтры
 *        сохранены, права и format проверяются, 401 без токена;
 *      — AuditLog REPORT_EXPORT;
 *      — статические проверки фронтенда/Electron/шрифтов.
 *   4. Остановка Backend, удаление временной БД и временного каталога.
 * Запуск: npm run verify:stage8
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage8_verify';
const PORT = process.env.STAGE8_PORT || '3401';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage8_data');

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

function scalar(db, sql) {
  const r = psqlRun(db, sql);
  if (r.status !== 0) throw new Error(`scalar-запрос упал: ${r.stderr}`);
  return r.stdout.trim();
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

/** Бинарный запрос (экспорт): статус, заголовки, буфер. */
async function apiBinary(path, token) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(60000),
  });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, buffer };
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UNKNOWN_ID = '00000000-0000-4000-8000-00000000ffff';

const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

const query = (kv) =>
  Object.entries(kv)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

/** Даты: сентябрь 2026 завершён (сегодня позже), отчётный период. */
const SEP_FROM = '2026-09-01';
const SEP_TO = '2026-09-30';
const CHECKIN = '2026-09-01';

// ---------- шаги ----------

console.log('== 1. Временная БД ==');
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

console.log('== 3. Запуск Backend ==');
const backend = spawn(process.execPath, ['dist/backend/main.js'], {
  env: {
    ...process.env,
    ...secrets,
    DATABASE_URL: tempUrl,
    PORT,
    HOST: '127.0.0.1',
    APP_VERSION: '0.1.0-stage8',
    DORMITORY_DATA_DIR: TEMP_DATA_DIR,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let backendLog = '';
backend.stdout.on('data', (b) => {
  backendLog += b.toString('utf8');
});
backend.stderr.on('data', (b) => {
  backendLog += b.toString('utf8');
});

function killBackend() {
  if (backend.exitCode === null && backend.pid) {
    try {
      spawn('taskkill', ['/pid', String(backend.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
}

let backendUp = false;
const deadline = Date.now() + 30_000;
while (Date.now() < deadline && !backendUp) {
  if (backend.exitCode !== null) break;
  try {
    const res = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(2000) });
    const body = await res.json();
    if (body?.data?.db === 'up') backendUp = true;
  } catch {
    /* ещё не поднялся */
  }
  if (!backendUp) await new Promise((r) => setTimeout(r, 400));
}
record('Backend запущен, db=up', backendUp, backendUp ? '' : `см. лог: ${backendLog.slice(-600)}`);

let adminToken = '';
let cmdToken = '';
const students = [];
const rooms = {};
let dormId = '';
let buildingId = '';

if (backendUp) {
  console.log('== 4. Setup, вход, пользователи, 401 ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp8_admin', password: 'AdminPass123', fullName: 'KP8 Admin' },
    });
    expectStatus(res, 201);
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp8_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp8_cmd', password: 'CmdPass1234', fullName: 'KP8 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp8_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  await check('без токена → 401 (dashboard и отчёты)', async () => {
    for (const path of [
      '/dashboard/summary',
      '/dashboard/charts?chart=checkins',
      '/dashboard/recent',
      '/reports/students',
      '/reports/students/export?format=pdf',
    ]) {
      const res = await api('GET', path);
      expectStatus(res, 401);
      if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 5. Данные: иерархия, студенты, проживание, финансы ==');
  await check('иерархия: общежитие, корпус, этаж, комнаты 101 (2) / 102 (1)', async () => {
    const dorm = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №1', address: 'ул. Университетская, 1' },
    });
    expectStatus(dorm, 201);
    dormId = dorm.body.data.id;

    const building = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Корпус А', status: 'ACTIVE' },
    });
    expectStatus(building, 201);
    buildingId = building.body.data.id;

    const floor = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(floor, 201);

    for (const [number, capacity] of [
      ['101', 2],
      ['102', 1],
    ]) {
      const room = await api('POST', '/rooms', {
        token: adminToken,
        body: { floorId: floor.body.data.id, number, capacity },
      });
      expectStatus(room, 201);
      rooms[number] = room.body.data.id;
    }
  });

  await check('4 студента → 201', async () => {
    for (let i = 1; i <= 4; i += 1) {
      const res = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: `Студент${i}`, firstName: `Иван${i}` },
      });
      expectStatus(res, 201);
      students.push(res.body.data.id);
    }
    if (students.length !== 4 || !students.every((id) => UUID_RE.test(id))) {
      throw new Error(`студенты: ${students.length}`);
    }
  });

  const [s1, s2, s3, s4] = students;

  await check('заселение s1,s2 → 101; s3 → 102 (2026-09-01)', async () => {
    for (const [studentId, roomId] of [
      [s1, rooms['101']],
      [s2, rooms['101']],
      [s3, rooms['102']],
    ]) {
      const res = await api('POST', '/accommodations', {
        token: adminToken,
        body: { studentId, roomId, checkInDate: CHECKIN },
      });
      expectStatus(res, 201);
    }
  });

  await check('архивирование s4 → 200', async () => {
    const res = await api('POST', `/students/${s4}/archive`, { token: adminToken });
    expectStatus(res, 200);
    if (res.body.data.status !== 'ARCHIVED') throw new Error(`status=${res.body.data.status}`);
  });

  await check('дефолтный тариф → 201', async () => {
    const res = await api('POST', '/tariffs', {
      token: adminToken,
      body: { name: 'Общежитие (дефолтный)', amount: '3000.00', validFrom: CHECKIN, isDefault: true },
    });
    expectStatus(res, 201);
  });

  await check('generate 2026/09 → created=3 (только ACTIVE)', async () => {
    const res = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 9 },
    });
    expectStatus(res, 200);
    const d = res.body.data ?? res.body;
    if (d.created !== 3 || d.skipped !== 0) throw new Error(`created=${d.created}, skipped=${d.skipped}`);
  });

  await check('платёж s1 1000 (2026-09-10) → 201', async () => {
    const res = await api('POST', '/payments', {
      token: adminToken,
      body: { studentId: s1, amount: '1000.00', paymentDate: '2026-09-10', paymentMethod: 'CASH' },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    if (res.body.data.status !== 'POSTED') throw new Error(`status=${res.body.data.status}`);
  });

  await check('выселение s3 (2026-09-15) → 200', async () => {
    const list = await api(
      'GET',
      `/accommodations?${query({ 'filter[studentId]': s3, 'filter[status]': 'ACTIVE' })}`,
      { token: adminToken },
    );
    expectStatus(list, 200);
    const acc = (list.body.data ?? [])[0];
    if (!acc) throw new Error('активное проживание не найдено');
    const res = await api('POST', `/accommodations/${acc.id}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-09-15' },
    });
    expectStatus(res, 200);
  });

  await check('переселение s1 → 102 (2026-09-20) → 201 (создаётся новое проживание)', async () => {
    const res = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: s1, newRoomId: rooms['102'], date: '2026-09-20' },
    });
    expectStatus(res, 201);
  });

  console.log('== 6. Dashboard: 7 карточек (ТЗ §11) ==');
  await check('summary A: студенты/места/комнаты/долг из данных', async () => {
    const res = await api('GET', '/dashboard/summary', { token: adminToken });
    expectStatus(res, 200);
    const d = res.body.data;
    const expected = {
      totalStudents: 3, // s4 в архиве
      currentResidents: 2, // s1, s2 (s3 выселен)
      freeBeds: 1, // 3 места − 2 занятых
      occupiedRooms: 2, // 101 и 102 заняты
      freeRooms: 0,
      debtorsCount: 3, // s1 2000, s2 3000, s3 3000
      totalDebt: '8000.00',
    };
    for (const [key, value] of Object.entries(expected)) {
      if (d[key] !== value) throw new Error(`${key}=${d[key]}, ожидалось ${value}`);
    }
  });

  await check('summary доступен и C', async () => {
    const res = await api('GET', '/dashboard/summary', { token: cmdToken });
    expectStatus(res, 200);
  });

  console.log('== 7. Dashboard: 4 графика ==');
  await check('checkins: 2026-09 → 4 (3 заселения + переселение)', async () => {
    const res = await api('GET', `/dashboard/charts?${query({ chart: 'checkins', dateFrom: SEP_FROM, dateTo: SEP_TO })}`, {
      token: adminToken,
    });
    expectStatus(res, 200);
    if (res.body.data.chart !== 'checkins') throw new Error(`chart=${res.body.data.chart}`);
    const point = (res.body.data.points ?? []).find((p) => p.period === '2026-09');
    if (!point || point.count !== 4) throw new Error(`точка 2026-09: ${JSON.stringify(point)}`);
  });

  await check('occupancy: корпус — места 3, занято 2, свободно 1, 66.67%', async () => {
    const res = await api('GET', '/dashboard/charts?chart=occupancy', { token: adminToken });
    expectStatus(res, 200);
    const points = res.body.data.points ?? [];
    if (points.length !== 1) throw new Error(`корпусов: ${points.length}`);
    const p = points[0];
    if (p.beds !== 3 || p.occupied !== 2 || p.free !== 1 || p.rate !== 66.67) {
      throw new Error(`точка: ${JSON.stringify(p)}`);
    }
  });

  await check('payments: 2026-09 → 1000.00', async () => {
    const res = await api('GET', `/dashboard/charts?${query({ chart: 'payments', dateFrom: SEP_FROM, dateTo: SEP_TO })}`, {
      token: adminToken,
    });
    expectStatus(res, 200);
    const point = (res.body.data.points ?? []).find((p) => p.period === '2026-09');
    if (!point || point.amount !== '1000.00') throw new Error(`точка: ${JSON.stringify(point)}`);
  });

  await check('chargesVsPayments: 2026-09 → 9000.00 / 1000.00', async () => {
    const res = await api(
      'GET',
      `/dashboard/charts?${query({ chart: 'chargesVsPayments', dateFrom: SEP_FROM, dateTo: SEP_TO })}`,
      { token: adminToken },
    );
    expectStatus(res, 200);
    const point = (res.body.data.points ?? []).find((p) => p.period === '2026-09');
    if (!point || point.charged !== '9000.00' || point.paid !== '1000.00') {
      throw new Error(`точка: ${JSON.stringify(point)}`);
    }
  });

  await check('графики: неверные параметры → 400', async () => {
    for (const qs of [
      'chart=bogus',
      'chart=checkins&dateFrom=2026-13-99',
      'chart=checkins&dateFrom=2026-10-01&dateTo=2026-09-01',
      'chart=payments&dateTo=вчера',
    ]) {
      const res = await api('GET', `/dashboard/charts?${qs}`, { token: adminToken });
      if (res.status !== 400) throw new Error(`${qs} → ${res.status}`);
      if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`${qs}: code=${errorCode(res)}`);
    }
  });

  console.log('== 8. Dashboard: последние события ==');
  await check('recent: заселения/выселения/платежи/операции, limit работает', async () => {
    const res = await api('GET', '/dashboard/recent?limit=2', { token: adminToken });
    expectStatus(res, 200);
    const d = res.body.data;
    if (!Array.isArray(d.checkins) || d.checkins.length !== 2) throw new Error(`checkins=${d.checkins?.length}`);
    if (!Array.isArray(d.checkouts) || d.checkouts.length !== 2) throw new Error(`checkouts=${d.checkouts?.length}`);
    if (!Array.isArray(d.payments) || d.payments.length !== 1) throw new Error(`payments=${d.payments?.length}`);
    if (!Array.isArray(d.adminOperations) || d.adminOperations.length < 1) {
      throw new Error('adminOperations пусты');
    }
    if (d.checkins[0].room !== '101' && d.checkins[0].room !== '102') {
      throw new Error(`комната: ${d.checkins[0].room}`);
    }
    for (const op of d.adminOperations) {
      if (['AUTH_LOGIN', 'AUTH_LOGOUT', 'SETUP_FIRST_ADMIN'].includes(op.action)) {
        throw new Error(`событие входа в операциях: ${op.action}`);
      }
    }
  });

  await check('recent: limit=0 → 400', async () => {
    const res = await api('GET', '/dashboard/recent?limit=0', { token: adminToken });
    expectStatus(res, 400);
  });

  console.log('== 9. Отчёты: предпросмотр всех типов (A) ==');
  const preview = async (scope, qs = '', token = adminToken) => {
    const res = await api('GET', `/reports/${scope}${qs ? `?${qs}` : ''}`, { token });
    expectStatus(res, 200);
    return res.body.data;
  };
  const expectRows = (data, count, label) => {
    if (data.meta.total !== count || data.rows.length !== count) {
      throw new Error(`${label}: total=${data.meta.total}, rows=${data.rows.length}, ожидалось ${count}`);
    }
    if (!Array.isArray(data.columns) || data.columns.length === 0) {
      throw new Error(`${label}: нет колонок`);
    }
  };

  await check('students:all → 4; residents → 2; archived → 1; groups → 1', async () => {
    expectRows(await preview('students'), 4, 'students:all');
    expectRows(await preview('students', 'type=residents'), 2, 'students:residents');
    expectRows(await preview('students', 'type=archived'), 1, 'students:archived');
    const groups = await preview('students', 'type=groups');
    expectRows(groups, 1, 'students:groups');
    if (groups.rows[0].total !== 3 || groups.rows[0].residents !== 2) {
      throw new Error(`группа: ${JSON.stringify(groups.rows[0])}`);
    }
  });

  await check('rooms: list → 2; occupancy → 2; free → 1; buildings → 1', async () => {
    expectRows(await preview('rooms'), 2, 'rooms:list'); // type по умолчанию list
    const occupancy = await preview('rooms', 'type=occupancy');
    expectRows(occupancy, 2, 'rooms:occupancy');
    const room101 = occupancy.rows.find((r) => r.number === '101');
    if (!room101 || room101.occupied !== 1 || room101.free !== 1 || room101.rate !== 50) {
      throw new Error(`101: ${JSON.stringify(room101)}`);
    }
    const free = await preview('rooms', 'type=free');
    expectRows(free, 1, 'rooms:free');
    const buildings = await preview('rooms', 'type=buildings');
    expectRows(buildings, 1, 'rooms:buildings');
    const b = buildings.rows[0];
    if (b.beds !== 3 || b.occupied !== 2 || b.free !== 1 || b.rate !== 66.67) {
      throw new Error(`корпус: ${JSON.stringify(b)}`);
    }
  });

  await check('accommodations: checkins → 4 (за период 09-01…09-19 → 3)', async () => {
    expectRows(await preview('accommodations'), 4, 'accommodations:checkins');
    const period = await preview(
      'accommodations',
      query({ dateFrom: SEP_FROM, dateTo: '2026-09-19' }),
    );
    expectRows(period, 3, 'accommodations:checkins (период)');
  });

  await check('accommodations: checkouts → 2; relocations → 1; studentHistory s1 → 2', async () => {
    expectRows(await preview('accommodations', 'type=checkouts'), 2, 'accommodations:checkouts');
    const relocations = await preview('accommodations', 'type=relocations');
    expectRows(relocations, 1, 'accommodations:relocations');
    const rel = relocations.rows[0];
    if (!String(rel.fromRoom).includes('101') || !String(rel.toRoom).includes('102')) {
      throw new Error(`переселение: ${JSON.stringify(rel)}`);
    }
    if (rel.actor !== 'kp8_admin') throw new Error(`actor=${rel.actor}`);
    const history = await preview(
      'accommodations',
      query({ type: 'studentHistory', studentId: s1 }),
    );
    expectRows(history, 2, 'accommodations:studentHistory');
  });

  await check('finance: charges → 3 (итог 9000.00); payments → 1', async () => {
    const charges = await preview('finance', query({ dateFrom: SEP_FROM, dateTo: SEP_TO }));
    expectRows(charges, 3, 'finance:charges');
    if (charges.meta.totals?.amount !== '9000.00') {
      throw new Error(`итог amount=${charges.meta.totals?.amount}`);
    }
    const payments = await preview('finance', query({ type: 'payments', dateFrom: SEP_FROM, dateTo: SEP_TO }));
    expectRows(payments, 1, 'finance:payments');
    if (payments.rows[0].amount !== '1000.00') throw new Error(`платёж: ${payments.rows[0].amount}`);
  });

  await check('finance: debts → 3 (итог 8000.00, только долг > 0)', async () => {
    const debts = await preview('finance', 'type=debts');
    expectRows(debts, 3, 'finance:debts');
    if (debts.meta.totals?.debt !== '8000.00') {
      throw new Error(`итог debt=${debts.meta.totals?.debt}`);
    }
    for (const row of debts.rows) {
      if (!(Number(row.debt) > 0)) throw new Error(`строка с долгом ≤ 0: ${JSON.stringify(row)}`);
    }
    // s4 (архив, без начислений) не попадает в отчёт
    if (debts.rows.some((r) => String(r.fullName).includes('Студент4'))) {
      throw new Error('в отчёте есть студент без долга');
    }
  });

  await check('finance: studentHistory s1 → ≥2; summary → 6 показателей', async () => {
    const history = await preview(
      'finance',
      query({ type: 'studentHistory', studentId: s1, dateFrom: SEP_FROM, dateTo: SEP_TO }),
    );
    if (history.meta.total < 2) throw new Error(`история: ${history.meta.total}`);
    const summary = await preview(
      'finance',
      query({ type: 'summary', dateFrom: SEP_FROM, dateTo: SEP_TO }),
    );
    expectRows(summary, 6, 'finance:summary');
    const debtRow = summary.rows.find((r) => r.metric === 'Общая задолженность');
    if (!debtRow || debtRow.amount !== '8000.00') {
      throw new Error(`задолженность: ${JSON.stringify(debtRow)}`);
    }
    const chargedRow = summary.rows.find((r) => r.metric === 'Начислено за период');
    if (!chargedRow || chargedRow.amount !== '9000.00') {
      throw new Error(`начислено: ${JSON.stringify(chargedRow)}`);
    }
  });

  console.log('== 10. Права отчётов (R-D-66): C против A ==');
  await check('C: разрешённые отчёты → 200', async () => {
    const allowed = [
      '/reports/students',
      '/reports/students?type=residents',
      '/reports/rooms',
      '/reports/rooms?type=occupancy',
      '/reports/accommodations',
      '/reports/accommodations?type=checkouts',
      '/reports/accommodations?type=relocations',
      `/reports/accommodations?type=studentHistory&studentId=${s1}`,
    ];
    for (const path of allowed) {
      const res = await api('GET', path, { token: cmdToken });
      if (res.status !== 200) throw new Error(`${path} → ${res.status}`);
    }
  });

  await check('C: запрещённые отчёты → 403 FORBIDDEN', async () => {
    const denied = [
      '/reports/students?type=archived',
      '/reports/students?type=groups',
      '/reports/rooms?type=free',
      '/reports/rooms?type=buildings',
      '/reports/finance',
      '/reports/finance?type=payments',
      '/reports/finance?type=debts',
      '/reports/finance?type=summary',
      `/reports/finance?type=studentHistory&studentId=${s1}`,
    ];
    for (const path of denied) {
      const res = await api('GET', path, { token: cmdToken });
      if (res.status !== 403) throw new Error(`${path} → ${res.status}`);
      if (errorCode(res) !== 'FORBIDDEN') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 11. Валидация отчётов → 400 ==');
  await check('неизвестный scope/type/фильтры/сортировка → 400 VALIDATION_ERROR', async () => {
    const cases = [
      '/reports/unknown',
      '/reports/students?type=bogus',
      '/reports/finance?type=all',
      '/reports/students?type=all&dateFrom=2026-09-01', // период не поддерживается
      '/reports/finance?type=charges&dateFrom=2026-10-01&dateTo=2026-09-01',
      '/reports/rooms?type=buildings&status=AVAILABLE',
      '/reports/students?type=all&status=DELETED',
      '/reports/accommodations?type=studentHistory', // без studentId
      '/reports/students?type=all&sort=bogus:asc',
      '/reports/students?type=all&buildingId=not-a-uuid',
      '/reports/finance?type=charges&groupId=12-%D0%91',
    ];
    for (const path of cases) {
      const res = await api('GET', path, { token: adminToken });
      if (res.status !== 400) throw new Error(`${path} → ${res.status}`);
      if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 12. Экспорт: PDF (R-D-67) ==');
  await check('PDF students: 200, %PDF, шрифт Roboto, имя файла', async () => {
    const res = await apiBinary('/reports/students/export?format=pdf', adminToken);
    if (res.status !== 200) throw new Error(`status=${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('application/pdf')) throw new Error(`content-type=${type}`);
    const disposition = res.headers.get('content-disposition') ?? '';
    if (!/^attachment; filename="report-students-all-\d{4}-\d{2}-\d{2}\.pdf"$/.test(disposition)) {
      throw new Error(`disposition=${disposition}`);
    }
    const text = res.buffer.toString('latin1');
    if (!text.startsWith('%PDF-') || !text.includes('%%EOF')) throw new Error('не PDF');
    if (!text.includes('FontFile2') || !text.includes('Roboto')) {
      throw new Error('шрифт не внедрён (кириллица не отобразится)');
    }
    if (res.buffer.length < 5000) throw new Error(`размер=${res.buffer.length}`);
  });

  console.log('== 13. Экспорт: XLSX (read-back + фильтры) ==');
  await check('XLSX finance:charges (сентябрь): заголовки, 3 строки, итог, автофильтр', async () => {
    const previewData = await preview('finance', query({ dateFrom: SEP_FROM, dateTo: SEP_TO }));
    const res = await apiBinary(
      `/reports/finance/export?${query({ format: 'xlsx', dateFrom: SEP_FROM, dateTo: SEP_TO })}`,
      adminToken,
    );
    if (res.status !== 200) throw new Error(`status=${res.status}`);
    if (res.buffer.subarray(0, 2).toString('ascii') !== 'PK') throw new Error('не XLSX (нет PK)');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    const sheet = wb.worksheets[0];
    if (!sheet) throw new Error('нет листа');

    const header = sheet.getRow(1);
    const labels = previewData.columns.map((c) => c.label);
    labels.forEach((label, i) => {
      if (header.getCell(i + 1).value !== label) {
        throw new Error(`заголовок ${i + 1}: ${header.getCell(i + 1).value} ≠ ${label}`);
      }
    });

    // Идентичность предпросмотра и экспорта (ТЗ §10.1)
    const dataRows = sheet.rowCount - 1 - (previewData.meta.totals ? 1 : 0);
    if (dataRows !== previewData.meta.total) {
      throw new Error(`строк в XLSX=${dataRows}, в предпросмотре=${previewData.meta.total}`);
    }

    // Денежная ячейка — число с форматом, итог на месте
    const amountCell = sheet.getRow(2).getCell(previewData.columns.findIndex((c) => c.key === 'amount') + 1);
    if (typeof amountCell.value !== 'number') throw new Error(`amount=${typeof amountCell.value}`);
    if (amountCell.numFmt !== '#,##0.00') throw new Error(`numFmt=${amountCell.numFmt}`);

    if (previewData.meta.totals) {
      const totalRow = sheet.getRow(sheet.rowCount);
      if (totalRow.getCell(1).value !== 'Итого') throw new Error('нет строки «Итого»');
    }
    if (!sheet.autoFilter) throw new Error('нет автофильтра');
  });

  await check('XLSX students:all (только архив): фильтр сохранён (1 строка)', async () => {
    const previewData = await preview('students', 'type=all&status=ARCHIVED');
    expectStatus({ status: 200, body: { data: previewData } }, 200);
    if (previewData.meta.total !== 1) throw new Error(`предпросмотр: ${previewData.meta.total}`);

    const res = await apiBinary(
      `/reports/students/export?${query({ format: 'xlsx', status: 'ARCHIVED' })}`,
      adminToken,
    );
    if (res.status !== 200) throw new Error(`status=${res.status}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    const sheet = wb.worksheets[0];
    const expectedRows = 1 + 1 + (previewData.meta.totals ? 1 : 0);
    if (sheet.rowCount !== expectedRows) {
      throw new Error(`строк=${sheet.rowCount}, ожидалось ${expectedRows}`);
    }
  });

  await check('XLSX finance:charges (октябрь, пусто): 0 строк — фильтр применён', async () => {
    const res = await apiBinary(
      `/reports/finance/export?${query({ format: 'xlsx', dateFrom: '2026-10-01', dateTo: '2026-10-31' })}`,
      adminToken,
    );
    if (res.status !== 200) throw new Error(`status=${res.status}`);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.buffer);
    const sheet = wb.worksheets[0];
    if (sheet.rowCount !== 1) throw new Error(`строк=${sheet.rowCount} (ожидалась только шапка)`);
  });

  console.log('== 14. Экспорт: права, формат, аудит ==');
  await check('C: экспорт finance → 403 (права на Backend)', async () => {
    const res = await apiBinary('/reports/finance/export?format=pdf', cmdToken);
    if (res.status !== 403) throw new Error(`status=${res.status}`);
    const body = JSON.parse(res.buffer.toString('utf8'));
    if (body?.error?.code !== 'FORBIDDEN') throw new Error(`code=${body?.error?.code}`);
  });

  await check('C: экспорт students:archived → 403; A: students:archived → 200', async () => {
    const denied = await apiBinary('/reports/students/export?format=pdf&type=archived', cmdToken);
    if (denied.status !== 403) throw new Error(`C → ${denied.status}`);
    const allowed = await apiBinary('/reports/students/export?format=pdf&type=archived', adminToken);
    if (allowed.status !== 200) throw new Error(`A → ${allowed.status}`);
    if (!allowed.buffer.toString('latin1').startsWith('%PDF-')) throw new Error('не PDF');
  });

  await check('format=csv → 400; неизвестный scope → 400', async () => {
    for (const path of [
      '/reports/students/export?format=csv',
      '/reports/students/export',
      '/reports/unknown/export?format=pdf',
    ]) {
      const res = await apiBinary(path, adminToken);
      if (res.status !== 400) throw new Error(`${path} → ${res.status}`);
    }
  });

  await check('audit: REPORT_EXPORT записан (scope/type/format)', async () => {
    const n = Number(scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='REPORT_EXPORT';`));
    if (n < 3) throw new Error(`REPORT_EXPORT=${n}`);
    const sample = scalar(
      TEMP_DB,
      `SELECT "newValues"::text FROM "AuditLog" WHERE action='REPORT_EXPORT' LIMIT 1;`,
    );
    if (!sample.includes('format')) throw new Error(`newValues=${sample.slice(0, 200)}`);
  });

  console.log('== 15. Статические проверки (фронтенд/Electron/шрифты) ==');
  const staticChecks = [
    ['DashboardPage.tsx существует', 'src/frontend/pages/Dashboard/DashboardPage.tsx'],
    ['ChartsSection.tsx существует', 'src/frontend/pages/Dashboard/ChartsSection.tsx'],
    ['RecentSection.tsx существует', 'src/frontend/pages/Dashboard/RecentSection.tsx'],
    ['ReportsPage.tsx существует', 'src/frontend/pages/Reports/ReportsPage.tsx'],
    ['сервис dashboard.ts существует', 'src/frontend/services/dashboard.ts'],
    ['сервис reports.ts существует', 'src/frontend/services/reports.ts'],
    ['shared/types/dashboard.ts существует', 'src/shared/types/dashboard.ts'],
    ['shared/types/reports.ts существует', 'src/shared/types/reports.ts'],
    ['шрифт Roboto (R-D-67)', 'resources/fonts/Roboto-Regular.ttf'],
    ['лицензия шрифта рядом', 'resources/fonts/LICENSE-Roboto.txt'],
  ];
  for (const [name, rel] of staticChecks) {
    record(name, existsSync(join(root, rel)));
  }

  await check('router: / → DashboardPage, /reports → ReportsPage', async () => {
    const router = readFileSync(join(root, 'src/frontend/app/router.tsx'), 'utf8');
    if (!/path="\/" element=\{<DashboardPage \/>\}/.test(router)) throw new Error('нет маршрута / → DashboardPage');
    if (!/path="\/reports" element=\{<ReportsPage \/>\}/.test(router)) throw new Error('нет маршрута /reports → ReportsPage');
    if (existsSync(join(root, 'src/frontend/pages/HomePage.tsx'))) throw new Error('HomePage.tsx не удалён');
  });

  await check('экспорт идёт через white-list IPC (R-D-68), не через backend:request', async () => {
    const reports = readFileSync(join(root, 'src/frontend/services/reports.ts'), 'utf8');
    if (!reports.includes('dormitoryApi.files.exportReport')) throw new Error('нет files.exportReport');
    if (!reports.includes('getToken')) throw new Error('токен не передаётся');
    const preload = readFileSync(join(root, 'electron/preload.ts'), 'utf8');
    if (!preload.includes('exportReport')) throw new Error('preload: нет exportReport');
    const filesIpc = readFileSync(join(root, 'electron/ipc/files.ts'), 'utf8');
    for (const needle of ['files:exportReport', 'EXPORT_SCOPES', 'EXPORT_FORMATS', 'EXPORT_QUERY_KEYS', 'showSaveDialog']) {
      if (!filesIpc.includes(needle)) throw new Error(`files.ts: нет ${needle}`);
    }
    // Бинарник не сериализуется в JSON ответа backend:request
    if (/backend:request[\s\S]{0,200}base64/i.test(reports)) throw new Error('база64 через backend:request');
  });

  await check('экспорт: Main сам обращается к Backend с Authorization', async () => {
    const filesIpc = readFileSync(join(root, 'electron/ipc/files.ts'), 'utf8');
    if (!filesIpc.includes('Authorization: `Bearer ${req.token}`')) {
      throw new Error('нет заголовка Authorization в обработчике экспорта');
    }
    if (!filesIpc.includes('/export')) throw new Error('нет вызова /reports/:scope/export');
    const index = readFileSync(join(root, 'electron/ipc/index.ts'), 'utf8');
    if (!index.includes('registerFilesIpc(opts.getWindow, opts.getManager)')) {
      throw new Error('registerFilesIpc не получает getManager');
    }
  });
}

// ---------- уборка ----------

console.log('== 16. Уборка ==');
killBackend();
await new Promise((r) => setTimeout(r, 500));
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
console.log('Этап 8 (Э8): Dashboard, отчёты §10 и экспорт PDF/XLSX работают.');
