/**
 * КП-4 (DEVELOPMENT_PLAN §Э6): заселение, выселение и переселение.
 *   1. Временная БД dormitory_stage6_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3400)
 *      и временном DORMITORY_DATA_DIR;
 *   3. Сценарии (таблица тестов ТЗ, строки 1–4, 10–11):
 *      №1 вместимость (нет свободных мест → 422, в БД только N записей),
 *      №2 двойное активное заселение (409) + конкурентные вставки одного
 *        студента в параллельных промисах (ровно один 201 и один 409),
 *      №3 неизвестные id (404: запись, студент, комната),
 *      №4 некорректный период (дата раньше заселения/в будущем/нереальная,
 *        закрытая/ремонтная комната, архивный студент, переселение в день
 *        заселения, пересечение с прошлым завершённым проживанием),
 *      №10 переселение — одна транзакция, обе записи в истории (D и D−1),
 *      №11 превышение вместимости при одновременных операциях (гонка R6),
 *      плюс: отмена заселения только ADMIN (R-D-54), права COMMANDANT
 *      (R-D-45), 401 без токена, пересчёт занятости комнаты/карты корпуса,
 *      фильтры и сортировка списка, audit-события.
 *   4. Остановка Backend, удаление временной БД и временного каталога.
 * Запуск: npm run verify:stage6
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage6_verify';
const PORT = process.env.STAGE6_PORT || '3400';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage6_data');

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

async function api(method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  return { status: res.status, body: data };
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

/** Даты: заселение/переселение — в прошлом (≤ сегодня, R-D-51). */
const CHECKIN = '2026-09-01';
const RELOCATE_DATE = '2026-10-01';

function isoDate(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${mo}-${dd}`;
}
const TOMORROW = isoDate(1);

const query = (kv) =>
  Object.entries(kv)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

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
    APP_VERSION: '0.1.0-stage6',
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
let dormId = '';
let buildingA = '';
let buildingB = '';
let floorA1 = '';
let floorB1 = '';
/** Комнаты: 101 (cap 1), 102 (cap 6), 103 (cap 2), 104 ремонт, 105 закрыта, 106 (cap 1, гонка), 201 (корпус Б). */
const rooms = {};
const students = [];

/** Заселение: возвращает ответ POST /accommodations. */
const checkIn = (token, studentId, roomId, checkInDate = CHECKIN, extra) =>
  api('POST', '/accommodations', { token, body: { studentId, roomId, checkInDate, ...(extra ?? {}) } });

if (backendUp) {
  console.log('== 4. Setup, вход, пользователи, 401 ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp6_admin', password: 'AdminPass123', fullName: 'KP6 Admin' },
    });
    expectStatus(res, 201);
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp6_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp6_cmd', password: 'CmdPass1234', fullName: 'KP6 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp6_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  await check('без токена → 401 (чтение и операции)', async () => {
    for (const [method, path, body] of [
      ['GET', '/accommodations'],
      ['POST', '/accommodations', { studentId: UNKNOWN_ID, roomId: UNKNOWN_ID, checkInDate: CHECKIN }],
      ['POST', '/accommodations/relocate', { studentId: UNKNOWN_ID, newRoomId: UNKNOWN_ID, date: CHECKIN }],
    ]) {
      const res = await api(method, path, { body });
      expectStatus(res, 401);
      if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 5. Структуры и студенты ==');
  await check('иерархия: общежитие, 2 корпуса, 2 этажа, 7 комнат', async () => {
    const dorm = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №1', address: 'ул. Университетская, 1' },
    });
    expectStatus(dorm, 201);
    dormId = dorm.body.data.id;

    const a = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Корпус А', status: 'ACTIVE' },
    });
    expectStatus(a, 201);
    buildingA = a.body.data.id;

    const b = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Корпус Б', status: 'ACTIVE' },
    });
    expectStatus(b, 201);
    buildingB = b.body.data.id;

    const fa = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId: buildingA, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(fa, 201);
    floorA1 = fa.body.data.id;

    const fb = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId: buildingB, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(fb, 201);
    floorB1 = fb.body.data.id;

    const specs = [
      ['101', 1, 'AVAILABLE', 'r101'],
      ['102', 6, 'AVAILABLE', 'r102'],
      ['103', 2, 'AVAILABLE', 'r103'],
      ['104', 2, 'MAINTENANCE', 'r104'],
      ['105', 2, 'CLOSED', 'r105'],
      ['106', 1, 'AVAILABLE', 'r106'],
    ];
    for (const [number, capacity, condition, key] of specs) {
      const res = await api('POST', '/rooms', {
        token: adminToken,
        body: { floorId: floorA1, number, capacity, condition },
      });
      expectStatus(res, 201);
      rooms[key] = res.body.data.id;
    }
    const far = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId: floorB1, number: '201', capacity: 2 },
    });
    expectStatus(far, 201);
    rooms.r201 = far.body.data.id;
  });

  await check('12 студентов → 201', async () => {
    for (let i = 1; i <= 12; i += 1) {
      const res = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: `Студент${i}`, firstName: `Иван${i}` },
      });
      expectStatus(res, 201);
      students.push(res.body.data.id);
    }
    if (students.length !== 12 || !students.every((id) => UUID_RE.test(id))) {
      throw new Error(`студенты: ${students.length}`);
    }
  });

  const [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12] = students;

  console.log('== 6. №3: неизвестные id → 404 ==');
  await check('выселение/заселение/карточка/переселение неизвестных → 404', async () => {
    const checkout = await api('POST', `/accommodations/${UNKNOWN_ID}/checkout`, {
      token: adminToken,
      body: { checkOutDate: CHECKIN },
    });
    expectStatus(checkout, 404);
    if (errorCode(checkout) !== 'NOT_FOUND') throw new Error(`checkout: ${errorCode(checkout)}`);

    const checkInRes = await checkIn(adminToken, UNKNOWN_ID, rooms.r101);
    expectStatus(checkInRes, 404);

    const card = await api('GET', `/accommodations/${UNKNOWN_ID}`, { token: adminToken });
    expectStatus(card, 404);

    const relocate = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: UNKNOWN_ID, newRoomId: rooms.r103, date: CHECKIN },
    });
    expectStatus(relocate, 404);
  });

  console.log('== 7. №1: вместимость ==');
  let a1 = '';
  let a5 = '';
  await check('заселение в пустую комнату cap=1 → 201', async () => {
    const res = await checkIn(adminToken, s1, rooms.r101);
    expectStatus(res, 201);
    a1 = res.body.data.id;
    if (res.body.data.status !== 'ACTIVE') throw new Error(`status: ${res.body.data.status}`);
  });

  await check('второй студент в занятую cap=1 → 422, в БД только 1 запись', async () => {
    const res = await checkIn(adminToken, s2, rooms.r101);
    expectStatus(res, 422);
    if (errorCode(res) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`code=${errorCode(res)}`);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "Accommodation" WHERE "roomId"='${rooms.r101}';`);
    if (n !== '1') throw new Error(`записей в комнате: ${n}`);
  });

  console.log('== 8. №2: двойное активное заселение и гонка ==');
  let a3 = '';
  await check('повторное заселение того же студента → 409', async () => {
    const first = await checkIn(adminToken, s3, rooms.r102);
    expectStatus(first, 201);
    a3 = first.body.data.id;

    const second = await checkIn(adminToken, s3, rooms.r102);
    expectStatus(second, 409);
    if (errorCode(second) !== 'CONFLICT') throw new Error(`code=${errorCode(second)}`);
  });

  await check('конкурентные вставки одного студента (параллельные промисы) → ровно 201 и 409', async () => {
    const [r1, r2] = await Promise.all([
      checkIn(adminToken, s4, rooms.r102),
      checkIn(adminToken, s4, rooms.r102),
    ]);
    const statuses = [r1.status, r2.status].sort();
    if (statuses[0] !== 201 || statuses[1] !== 409) {
      throw new Error(`статусы: ${[r1.status, r2.status].join(', ')}`);
    }
    const active = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "Accommodation" WHERE "studentId"='${s4}' AND status='ACTIVE';`,
    );
    if (active !== '1') throw new Error(`активных записей студента: ${active}`);
  });

  console.log('== 9. №4: некорректный период и состояния ==');
  await check('дата выселения раньше заселения → 400 (R-D-52)', async () => {
    const res = await api('POST', `/accommodations/${a1}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-01-01' },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR' && errorCode(res) !== 'BUSINESS_RULE_VIOLATION') {
      throw new Error(`code=${errorCode(res)}`);
    }
    const row = scalar(TEMP_DB, `SELECT status FROM "Accommodation" WHERE id='${a1}';`);
    if (row !== 'ACTIVE') throw new Error(`запись изменилась: ${row}`);
  });

  await check('лишние поля (reason) в checkout и check-in → 400', async () => {
    const checkout = await api('POST', `/accommodations/${a1}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-10-01', reason: 'переезд' },
    });
    expectStatus(checkout, 400);
    if (errorCode(checkout) !== 'VALIDATION_ERROR') throw new Error(`checkout: ${errorCode(checkout)}`);

    const checkInRes = await checkIn(adminToken, s5, rooms.r102, CHECKIN, { reason: 'хостел' });
    expectStatus(checkInRes, 400);
    if (errorCode(checkInRes) !== 'VALIDATION_ERROR') throw new Error(`check-in: ${errorCode(checkInRes)}`);
  });

  await check('дата заселения в будущем → 400 (R-D-51)', async () => {
    const res = await checkIn(adminToken, s5, rooms.r102, TOMORROW);
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR' && errorCode(res) !== 'BUSINESS_RULE_VIOLATION') {
      throw new Error(`code=${errorCode(res)}`);
    }
  });

  await check('нереальная дата 2026-02-30 → 400 (ТЗ §8.1 «корректна ли дата»)', async () => {
    const res = await checkIn(adminToken, s5, rooms.r102, '2026-02-30');
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('закрытая и ремонтная комната → 422', async () => {
    const closed = await checkIn(adminToken, s5, rooms.r105);
    expectStatus(closed, 422);
    if (errorCode(closed) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`closed: ${errorCode(closed)}`);

    const maintenance = await checkIn(adminToken, s5, rooms.r104);
    expectStatus(maintenance, 422);
    if (errorCode(maintenance) !== 'BUSINESS_RULE_VIOLATION') {
      throw new Error(`maintenance: ${errorCode(maintenance)}`);
    }
  });

  await check('архивный студент → 422 (R-D-30, COMMANDANT не обходит)', async () => {
    const archive = await api('POST', `/students/${s12}/archive`, { token: adminToken });
    expectStatus(archive, 200);

    const byAdmin = await checkIn(adminToken, s12, rooms.r102);
    expectStatus(byAdmin, 422);

    const byCmd = await checkIn(cmdToken, s12, rooms.r102);
    expectStatus(byCmd, 422);

    const n = scalar(TEMP_DB, `SELECT count(*) FROM "Accommodation" WHERE "studentId"='${s12}';`);
    if (n !== '0') throw new Error(`записей у архивного: ${n}`);
  });

  await check('переселение в ту же комнату → 400; в будущем → 400; в день заселения → 422', async () => {
    const same = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: s3, newRoomId: rooms.r102, date: RELOCATE_DATE },
    });
    expectStatus(same, 400);

    const future = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: s3, newRoomId: rooms.r103, date: TOMORROW },
    });
    expectStatus(future, 400);

    const sameDay = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: s3, newRoomId: rooms.r103, date: CHECKIN },
    });
    expectStatus(sameDay, 422);
    if (errorCode(sameDay) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`code=${errorCode(sameDay)}`);

    const row = scalar(TEMP_DB, `SELECT status FROM "Accommodation" WHERE id='${a3}';`);
    if (row !== 'ACTIVE') throw new Error(`запись изменилась: ${row}`);
  });

  await check('заселение после отказов проходит → 201', async () => {
    const res = await checkIn(adminToken, s5, rooms.r102);
    expectStatus(res, 201);
    a5 = res.body.data.id;
  });

  await check('заселение в корпус Б (filter[buildingId] позже) → 201', async () => {
    const res = await checkIn(adminToken, s11, rooms.r201);
    expectStatus(res, 201);
  });

  console.log('== 10. №10: переселение — одна транзакция, обе записи ==');
  let a6old = '';
  let a6new = '';
  await check('заселение s6 → 201', async () => {
    const res = await checkIn(adminToken, s6, rooms.r102);
    expectStatus(res, 201);
    a6old = res.body.data.id;
  });

  await check('переселение → 201; новая комната получает день D', async () => {
    const res = await api('POST', '/accommodations/relocate', {
      token: adminToken,
      body: { studentId: s6, newRoomId: rooms.r103, date: RELOCATE_DATE },
    });
    expectStatus(res, 201);
    a6new = res.body.data.id;
    if (a6new === a6old) throw new Error('новая запись совпала со старой');
    if (res.body.data.checkInDate !== RELOCATE_DATE) throw new Error(`checkInDate: ${res.body.data.checkInDate}`);
  });

  await check('старая запись: COMPLETED с checkOutDate = D−1; новая: ACTIVE с D', async () => {
    const oldRow = scalar(
      TEMP_DB,
      `SELECT status || '|' || coalesce("checkOutDate"::text, 'NULL') FROM "Accommodation" WHERE id='${a6old}';`,
    );
    if (oldRow !== 'COMPLETED|2026-09-30') throw new Error(`старая: ${oldRow}`);
    const newRow = scalar(
      TEMP_DB,
      `SELECT status || '|' || "checkInDate"::text || '|' || coalesce("checkOutDate"::text, 'NULL') FROM "Accommodation" WHERE id='${a6new}';`,
    );
    if (newRow !== `ACTIVE|${RELOCATE_DATE}|NULL`) throw new Error(`новая: ${newRow}`);
  });

  await check('обе записи в истории студента и в списке filter[studentId]', async () => {
    const history = await api('GET', `/students/${s6}/accommodations`, { token: cmdToken });
    expectStatus(history, 200);
    const items = history.body?.data ?? [];
    if (items.length !== 2) throw new Error(`в истории: ${items.length}`);
    const oldItem = items.find((i) => i.id === a6old);
    const newItem = items.find((i) => i.id === a6new);
    if (!oldItem || oldItem.status !== 'COMPLETED' || oldItem.checkOutDate !== '2026-09-30') {
      throw new Error(`старая в истории: ${JSON.stringify(oldItem)}`);
    }
    if (!newItem || newItem.status !== 'ACTIVE' || newItem.checkInDate !== RELOCATE_DATE) {
      throw new Error(`новая в истории: ${JSON.stringify(newItem)}`);
    }

    const list = await api('GET', `/accommodations?${query({ 'filter[studentId]': s6 })}`, {
      token: adminToken,
    });
    expectStatus(list, 200);
    const ids = (list.body?.data ?? []).map((i) => i.id).sort();
    if (JSON.stringify(ids) !== JSON.stringify([a6old, a6new].sort())) {
      throw new Error(`в списке: ${ids.join(',')}`);
    }
  });

  await check('карточка записи: updatedAt есть, updatedBy отсутствует', async () => {
    const res = await api('GET', `/accommodations/${a6new}`, { token: cmdToken });
    expectStatus(res, 200);
    const data = res.body?.data ?? {};
    if (!data.updatedAt) throw new Error('нет updatedAt');
    if ('updatedBy' in data) throw new Error('updatedBy не должен существовать (DATABASE_DESIGN §8.10)');
    if (data.buildingName !== 'Корпус А' || data.floorNumber !== 1) throw new Error('контекст комнаты');
  });

  await check('занятость: комната старая/новая и карта корпуса пересчитаны', async () => {
    const oldRoom = await api('GET', `/rooms/${rooms.r102}`, { token: adminToken });
    expectStatus(oldRoom, 200);
    // s3, s4, s5 (s6 переехал) — активных 3 из 6
    if (oldRoom.body.data.occupiedCount !== 3) {
      throw new Error(`r102 occupied: ${oldRoom.body.data.occupiedCount}`);
    }

    const newRoom = await api('GET', `/rooms/${rooms.r103}`, { token: adminToken });
    expectStatus(newRoom, 200);
    if (newRoom.body.data.occupiedCount !== 1 || newRoom.body.data.occupancy !== 'PARTIALLY_OCCUPIED') {
      throw new Error(`r103: ${JSON.stringify(newRoom.body.data)}`);
    }

    const map = await api('GET', `/buildings/${buildingA}/occupancy`, { token: adminToken });
    expectStatus(map, 200);
    const flat = (map.body?.data?.floors ?? []).flatMap((f) => f.rooms ?? []);
    const byNumber = Object.fromEntries(flat.map((r) => [r.number, r]));
    if (byNumber['102']?.occupied !== 3) throw new Error(`карта 102: ${JSON.stringify(byNumber['102'])}`);
    if (byNumber['103']?.occupied !== 1) throw new Error(`карта 103: ${JSON.stringify(byNumber['103'])}`);
    if (byNumber['101']?.occupied !== 1) throw new Error(`карта 101: ${JSON.stringify(byNumber['101'])}`);
  });

  console.log('== 11. №11: превышение вместимости при одновременных операциях (R6) ==');
  await check('параллельные заселения двух студентов в cap=1 → один успех, второй отказ', async () => {
    const [r1, r2] = await Promise.all([
      checkIn(adminToken, s7, rooms.r106),
      checkIn(adminToken, s8, rooms.r106),
    ]);
    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    if (statuses[0] !== 201) throw new Error(`статусы: ${r1.status}, ${r2.status}`);
    if (statuses[1] !== 422 && statuses[1] !== 409) {
      throw new Error(`второй статус: ${statuses[1]} (ожидался 422/409)`);
    }
    const active = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "Accommodation" WHERE "roomId"='${rooms.r106}' AND status='ACTIVE';`,
    );
    if (active !== '1') throw new Error(`активных в комнате: ${active}`);
  });

  console.log('== 12. Выселение, пересечение периодов и пересчёт занятости ==');
  await check('COMMANDANT: выселение → 200, запись остаётся в истории (R-D-53)', async () => {
    const res = await api('POST', `/accommodations/${a5}/checkout`, {
      token: cmdToken,
      body: { checkOutDate: '2026-11-01' },
    });
    expectStatus(res, 200);
    if (res.body.data.status !== 'COMPLETED') throw new Error(`status: ${res.body.data.status}`);
    const row = scalar(
      TEMP_DB,
      `SELECT status || '|' || coalesce("checkOutDate"::text, 'NULL') FROM "Accommodation" WHERE id='${a5}';`,
    );
    if (row !== 'COMPLETED|2026-11-01') throw new Error(`БД: ${row}`);
  });

  await check('повторное выселение → 422', async () => {
    const res = await api('POST', `/accommodations/${a5}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-11-02' },
    });
    expectStatus(res, 422);
  });

  await check('занятость комнаты и карты уменьшилась после выселения', async () => {
    const room = await api('GET', `/rooms/${rooms.r102}`, { token: adminToken });
    expectStatus(room, 200);
    if (room.body.data.occupiedCount !== 2) {
      throw new Error(`r102 occupied: ${room.body.data.occupiedCount}`);
    }
    const map = await api('GET', `/buildings/${buildingA}/occupancy`, { token: adminToken });
    expectStatus(map, 200);
    const flat = (map.body?.data?.floors ?? []).flatMap((f) => f.rooms ?? []);
    const cell = flat.find((r) => r.number === '102');
    if (cell?.occupied !== 2) throw new Error(`карта 102: ${JSON.stringify(cell)}`);
  });

  await check('дата заселения пересекается с прошлым проживанием → 409 (R-D-55)', async () => {
    const res = await checkIn(adminToken, s5, rooms.r102, '2026-10-01');
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('дата заселения после прошлого проживания → 201, занятость вернулась', async () => {
    const res = await checkIn(adminToken, s5, rooms.r102, '2026-11-02');
    expectStatus(res, 201);
    const room = await api('GET', `/rooms/${rooms.r102}`, { token: adminToken });
    expectStatus(room, 200);
    if (room.body.data.occupiedCount !== 3) {
      throw new Error(`r102 occupied: ${room.body.data.occupiedCount}`);
    }
  });

  console.log('== 13. Отмена заселения — только ADMIN (R-D-54) ==');
  let a9 = '';
  await check('заселение s9 → 201', async () => {
    const res = await checkIn(adminToken, s9, rooms.r102);
    expectStatus(res, 201);
    a9 = res.body.data.id;
  });

  await check('COMMANDANT: cancel → 403, запись не изменилась', async () => {
    const res = await api('POST', `/accommodations/${a9}/cancel`, { token: cmdToken });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
    const row = scalar(TEMP_DB, `SELECT status FROM "Accommodation" WHERE id='${a9}';`);
    if (row !== 'ACTIVE') throw new Error(`запись изменилась: ${row}`);
  });

  await check('ADMIN: cancel → 200, CANCELLED БЕЗ checkOutDate', async () => {
    const res = await api('POST', `/accommodations/${a9}/cancel`, { token: adminToken });
    expectStatus(res, 200);
    if (res.body.data.status !== 'CANCELLED') throw new Error(`status: ${res.body.data.status}`);
    if (res.body.data.checkOutDate !== null) throw new Error(`checkOutDate: ${res.body.data.checkOutDate}`);
    const row = scalar(
      TEMP_DB,
      `SELECT status || '|' || coalesce("checkOutDate"::text, 'NULL') FROM "Accommodation" WHERE id='${a9}';`,
    );
    if (row !== 'CANCELLED|NULL') throw new Error(`БД: ${row}`);
  });

  await check('повторная отмена → 422', async () => {
    const res = await api('POST', `/accommodations/${a9}/cancel`, { token: adminToken });
    expectStatus(res, 422);
  });

  await check('после отмены студент снова заселяется → 201 (слот свободен)', async () => {
    const res = await checkIn(adminToken, s9, rooms.r102);
    expectStatus(res, 201);
    const checkout = await api('POST', `/accommodations/${res.body.data.id}/checkout`, {
      token: adminToken,
      body: { checkOutDate: '2026-11-05' },
    });
    expectStatus(checkout, 200);
  });

  console.log('== 14. Права COMMANDANT (R-D-45) ==');
  await check('C: список → 200; заселение → 201; переселение → 201; выселение → 200', async () => {
    const list = await api('GET', '/accommodations?limit=5', { token: cmdToken });
    expectStatus(list, 200);
    if (!Array.isArray(list.body?.data) || list.body.data.length < 1) throw new Error('список пуст');

    const inRes = await checkIn(cmdToken, s10, rooms.r102);
    expectStatus(inRes, 201);

    const relo = await api('POST', '/accommodations/relocate', {
      token: cmdToken,
      body: { studentId: s10, newRoomId: rooms.r103, date: '2026-10-05' },
    });
    expectStatus(relo, 201);

    const out = await api('POST', `/accommodations/${relo.body.data.id}/checkout`, {
      token: cmdToken,
      body: { checkOutDate: '2026-11-10' },
    });
    expectStatus(out, 200);
  });

  console.log('== 15. Список: фильтры и сортировка (API §16.8) ==');
  await check('filter[status]: ACTIVE и COMPLETED, мусорный статус → 400', async () => {
    const active = await api('GET', `/accommodations?${query({ 'filter[status]': 'ACTIVE', limit: 100 })}`, {
      token: adminToken,
    });
    expectStatus(active, 200);
    if (!active.body.data.length) throw new Error('ACTIVE пуст');
    if (active.body.data.some((i) => i.status !== 'ACTIVE')) throw new Error('лишние статусы');

    const completed = await api('GET', `/accommodations?${query({ 'filter[status]': 'COMPLETED' })}`, {
      token: adminToken,
    });
    expectStatus(completed, 200);
    if (!completed.body.data.some((i) => i.id === a6old)) throw new Error('завершённая запись не найдена');

    const bad = await api('GET', `/accommodations?${query({ 'filter[status]': 'ZOMBIE' })}`, {
      token: adminToken,
    });
    expectStatus(bad, 400);
    if (errorCode(bad) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(bad)}`);
  });

  await check('filter[studentId]/[roomId]/[buildingId] узкие выборки', async () => {
    const byStudent = await api('GET', `/accommodations?${query({ 'filter[studentId]': s6 })}`, {
      token: cmdToken,
    });
    expectStatus(byStudent, 200);
    if (byStudent.body.data.length !== 2 || byStudent.body.data.some((i) => i.studentId !== s6)) {
      throw new Error(`studentId: ${byStudent.body.data.length}`);
    }

    const byRoom = await api('GET', `/accommodations?${query({ 'filter[roomId]': rooms.r103 })}`, {
      token: adminToken,
    });
    expectStatus(byRoom, 200);
    if (!byRoom.body.data.some((i) => i.id === a6new)) throw new Error('запись комнаты не найдена');
    if (byRoom.body.data.some((i) => i.roomId !== rooms.r103)) throw new Error('лишние комнаты');

    const byBuilding = await api('GET', `/accommodations?${query({ 'filter[buildingId]': buildingB })}`, {
      token: adminToken,
    });
    expectStatus(byBuilding, 200);
    if (byBuilding.body.data.length !== 1 || byBuilding.body.data[0].buildingId !== buildingB) {
      throw new Error(`buildingId: ${JSON.stringify(byBuilding.body.data.map((i) => i.buildingId))}`);
    }

    const badStudent = await api('GET', `/accommodations?${query({ 'filter[studentId]': 'oops' })}`, {
      token: adminToken,
    });
    expectStatus(badStudent, 400);
  });

  await check('dateFrom/dateTo по дате заселения, кривая дата → 400', async () => {
    const range = await api(
      'GET',
      `/accommodations?${query({ dateFrom: RELOCATE_DATE, dateTo: RELOCATE_DATE })}`,
      { token: adminToken },
    );
    expectStatus(range, 200);
    if (!range.body.data.length) throw new Error('пустой диапазон');
    if (range.body.data.some((i) => i.checkInDate !== RELOCATE_DATE)) {
      throw new Error(`даты: ${range.body.data.map((i) => i.checkInDate).join(',')}`);
    }

    const bad = await api('GET', `/accommodations?${query({ dateFrom: '2026-9-1' })}`, {
      token: adminToken,
    });
    expectStatus(bad, 400);
  });

  await check('sort=checkInDate:asc монотонен; мусорная сортировка/limit → 400', async () => {
    const sorted = await api('GET', `/accommodations?${query({ sort: 'checkInDate:asc', limit: 100 })}`, {
      token: adminToken,
    });
    expectStatus(sorted, 200);
    const dates = sorted.body.data.map((i) => i.checkInDate);
    const shuffled = [...dates].sort();
    if (JSON.stringify(dates) !== JSON.stringify(shuffled)) {
      throw new Error(`порядок: ${dates.slice(0, 5).join(',')}…`);
    }

    const badSort = await api('GET', '/accommodations?sort=passwordHash:asc', { token: adminToken });
    expectStatus(badSort, 400);
    const badLimit = await api('GET', '/accommodations?limit=101', { token: adminToken });
    expectStatus(badLimit, 400);
  });

  console.log('== 16. AuditLog ==');
  await check('audit: 4 действия модуля ≥ 1', async () => {
    for (const action of [
      'ACCOMMODATION_CHECK_IN',
      'ACCOMMODATION_CHECK_OUT',
      'ACCOMMODATION_RELOCATE',
      'ACCOMMODATION_CANCEL',
    ]) {
      const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='${action}';`);
      if (Number(n) < 1) throw new Error(`${action}=${n}`);
    }
  });

  await check('audit: переселение содержит обе записи проживания', async () => {
    const row = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "AuditLog" WHERE action='ACCOMMODATION_RELOCATE'
         AND "newValues"::text LIKE '%${a6old}%' AND "newValues"::text LIKE '%${a6new}%';`,
    );
    // одна запись: entityId = новая, previousValues содержит старую
    const both = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "AuditLog" WHERE action='ACCOMMODATION_RELOCATE'
         AND ("previousValues"::text LIKE '%${a6old}%' OR "newValues"::text LIKE '%${a6old}%')
         AND ("previousValues"::text LIKE '%${a6new}%' OR "newValues"::text LIKE '%${a6new}%');`,
    );
    if (Number(both) < 1) throw new Error(`обе записи в одном событии: ${both} (строк с newValues: ${row})`);
  });
}

// ---------- уборка ----------

console.log('== 17. Уборка ==');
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
console.log('КП-4 (Э6): заселение, выселение, переселение, отмена и гонки работают.');
