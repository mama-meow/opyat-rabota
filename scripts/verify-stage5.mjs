/**
 * КП-3 (DEVELOPMENT_PLAN §Э5): корпуса, этажи, комнаты и фотографии (R-D-48).
 *   1. Временная БД dormitory_stage5_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3399)
 *      и временном DORMITORY_DATA_DIR (фото не трогают рабочий storage);
 *   3. Сценарии: иерархия Dormitory→Building→Floor→Room, unique-номера
 *      этажей/комнат (409), CRUD без Delete (R-D-46), права
 *      ADMIN/COMMANDANT (403, R-D-49), валидация DTO (400) и запрет
 *      ручного `occupancy` (422, API §16.7), карта занятости и карточка
 *      комнаты (до Э6 occupied = 0 — реальное состояние), фотографии
 *      JSON+base64: лимиты/сигнатура (400/413), файл на диске, главное
 *      фото, удаление (R-D-36/47/50), audit-события;
 *   4. Остановка Backend, удаление временной БД и временного каталога.
 * Запуск: npm run verify:stage5
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage5_verify';
const PORT = process.env.STAGE5_PORT || '3399';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage5_data');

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

/** PNG-сигнатура + заполнение (сигнатуру проверяет сервис, R-D-36). */
const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64');
const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString('base64');
const FAKE_PNG_BASE64 = Buffer.from('это не png вовсе', 'utf8').toString('base64');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    APP_VERSION: '0.1.0-stage5',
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
let buildingId = '';
let otherBuildingId = '';
let floorId = '';
let otherFloorId = '';
let roomId = '';
let roomOtherFloorId = '';

if (backendUp) {
  console.log('== 4. Setup, вход, пользователи ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp5_admin', password: 'AdminPass123', fullName: 'KP5 Admin' },
    });
    expectStatus(res, 201);
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp5_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp5_cmd', password: 'CmdPass1234', fullName: 'KP5 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp5_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  await check('без токена → 401 (все маршруты структур за auth)', async () => {
    for (const path of ['/dormitories', '/buildings', '/floors', '/rooms']) {
      const res = await api('GET', path);
      expectStatus(res, 401);
      if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 5. Общежития (API §16.4) ==');
  await check('ADMIN: POST /dormitories → 201', async () => {
    const res = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №1', address: 'ул. Университетская, 1' },
    });
    expectStatus(res, 201);
    dormId = res.body?.data?.id;
    if (!UUID_RE.test(dormId ?? '')) throw new Error(`id: ${dormId}`);
    if ('occupancy' in (res.body?.data ?? {})) throw new Error('занятость в ответе создания');
  });

  await check('COMMANDANT: POST /dormitories → 403 (R-D-49)', async () => {
    const res = await api('POST', '/dormitories', {
      token: cmdToken,
      body: { name: 'Чужое общежитие' },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('дубль имени общежития → 409', async () => {
    const res = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №1' },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('пустое имя → 400 VALIDATION_ERROR', async () => {
    const res = await api('POST', '/dormitories', { token: adminToken, body: { name: '   ' } });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('GET /dormitories: A и C читают список', async () => {
    for (const token of [adminToken, cmdToken]) {
      const res = await api('GET', '/dormitories?limit=10', { token });
      expectStatus(res, 200);
      if (!Array.isArray(res.body?.data) || res.body.data.length < 1) throw new Error('список пуст');
      if (!res.body?.meta?.total) throw new Error(`meta: ${JSON.stringify(res.body?.meta)}`);
    }
  });

  await check('PATCH /dormitories/:id → 200 (ADMIN), 403 (COMMANDANT)', async () => {
    const denied = await api('PATCH', `/dormitories/${dormId}`, {
      token: cmdToken,
      body: { description: 'взлом' },
    });
    expectStatus(denied, 403);

    const ok = await api('PATCH', `/dormitories/${dormId}`, {
      token: adminToken,
      body: { description: 'Основное общежитие' },
    });
    expectStatus(ok, 200);
    if (ok.body?.data?.description !== 'Основное общежитие') throw new Error('описание не сохранилось');
  });

  console.log('== 6. Корпуса (API §16.5) ==');
  await check('ADMIN: POST /buildings → 201', async () => {
    const res = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Корпус А', status: 'ACTIVE' },
    });
    expectStatus(res, 201);
    buildingId = res.body?.data?.id;
    if (res.body?.data?.floorCount !== 0) throw new Error(`floorCount: ${res.body?.data?.floorCount}`);
  });

  await check('дубль имени корпуса в одном общежитии → 409', async () => {
    const res = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Корпус А' },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('floorCount — вычисляемое поле, в DTO не принимается → 400', async () => {
    const res = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: dormId, name: 'Corpus B', floorCount: 5 },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
    const row = scalar(TEMP_DB, `SELECT count(*) FROM "Building" WHERE "dormitoryId"='${dormId}';`);
    if (row !== '1') throw new Error(`корпусов в общежитии: ${row} — запись прошла`);
  });

  await check('тот же номер/имя в другом общежитии допустим → 201', async () => {
    const secondDorm = await api('POST', '/dormitories', {
      token: adminToken,
      body: { name: 'Общежитие №2' },
    });
    expectStatus(secondDorm, 201);
    const res = await api('POST', '/buildings', {
      token: adminToken,
      body: { dormitoryId: secondDorm.body.data.id, name: 'Корпус А' },
    });
    expectStatus(res, 201);
    otherBuildingId = res.body?.data?.id;
  });

  await check('GET /buildings?filter[dormitoryId] фильтрует, неверный статус → 400', async () => {
    const list = await api('GET', `/buildings?${encodeURIComponent('filter[dormitoryId]')}=${dormId}`, {
      token: adminToken,
    });
    expectStatus(list, 200);
    if (list.body?.data?.length !== 1 || list.body.data[0].id !== buildingId) {
      throw new Error(`найдено: ${JSON.stringify(list.body?.data?.map((b) => b.id))}`);
    }
    const bad = await api('GET', `/buildings?${encodeURIComponent('filter[status]')}=ZOMBIE`, {
      token: adminToken,
    });
    expectStatus(bad, 400);
    const badSort = await api('GET', '/buildings?sort=passwordHash:asc', { token: adminToken });
    expectStatus(badSort, 400);
  });

  await check('COMMANDANT: POST/PATCH /buildings → 403', async () => {
    const create = await api('POST', '/buildings', {
      token: cmdToken,
      body: { dormitoryId: dormId, name: 'Корпус В' },
    });
    expectStatus(create, 403);
    const patch = await api('PATCH', `/buildings/${buildingId}`, {
      token: cmdToken,
      body: { status: 'INACTIVE' },
    });
    expectStatus(patch, 403);
    const row = scalar(TEMP_DB, `SELECT status FROM "Building" WHERE id='${buildingId}';`);
    if (row !== 'ACTIVE') throw new Error(`статус изменился: ${row}`);
  });

  console.log('== 7. Этажи (API §16.6) ==');
  await check('GET /floors без filter[buildingId] → 400', async () => {
    const res = await api('GET', '/floors', { token: adminToken });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('ADMIN: POST /floors → 201 (номер ≥ 1)', async () => {
    const res = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(res, 201);
    floorId = res.body?.data?.id;
    if (res.body?.data?.floorNumber !== 1) throw new Error('номер этажа не сохранился');

    const zero = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId, floorNumber: 0 },
    });
    expectStatus(zero, 400);
  });

  await check('дубль номера этажа в корпусе → 409', async () => {
    const res = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId, floorNumber: 1 },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('тот же номер этажа в другом корпусе допустим → 201', async () => {
    const res = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId: otherBuildingId, floorNumber: 1 },
    });
    expectStatus(res, 201);
    otherFloorId = res.body?.data?.id;
  });

  await check('COMMANDANT: POST/PATCH /floors → 403', async () => {
    const create = await api('POST', '/floors', {
      token: cmdToken,
      body: { buildingId, floorNumber: 99 },
    });
    expectStatus(create, 403);
    const patch = await api('PATCH', `/floors/${floorId}`, {
      token: cmdToken,
      body: { name: 'Чужой' },
    });
    expectStatus(patch, 403);
  });

  await check('GET /floors?filter[buildingId] → список этажей корпуса', async () => {
    const res = await api('GET', `/floors?${encodeURIComponent('filter[buildingId]')}=${buildingId}`, {
      token: cmdToken,
    });
    expectStatus(res, 200);
    if (res.body?.data?.length !== 1) throw new Error(`найдено ${res.body?.data?.length}`);
    if (res.body.data[0].name !== 'Первый') throw new Error('не тот этаж');
  });

  console.log('== 8. Комнаты (API §16.7) ==');
  await check('ADMIN: POST /rooms → 201 (без вычисленной занятости)', async () => {
    const res = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId, number: '101', capacity: 4, roomType: '4-местная' },
    });
    expectStatus(res, 201);
    roomId = res.body?.data?.id;
    if (!UUID_RE.test(roomId ?? '')) throw new Error(`id: ${roomId}`);
    if ('occupancy' in (res.body?.data ?? {})) throw new Error('occupancy в ответе создания');
    if ('occupiedCount' in (res.body?.data ?? {})) throw new Error('occupiedCount в ответе создания');
  });

  await check('дубль номера комнаты на этаже → 409', async () => {
    const res = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId, number: '101', capacity: 2 },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('тот же номер на другом этаже допустим → 201', async () => {
    const res = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId: otherFloorId, number: '101', capacity: 2 },
    });
    expectStatus(res, 201);
    roomOtherFloorId = res.body?.data?.id;
  });

  await check('capacity < 1 / неизвестный этаж / неверный condition → 400/404', async () => {
    const capacity = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId, number: '102', capacity: 0 },
    });
    expectStatus(capacity, 400);
    if (errorCode(capacity) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(capacity)}`);

    const missingFloor = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId: '00000000-0000-4000-8000-00000000ffff', number: '103', capacity: 2 },
    });
    expectStatus(missingFloor, 404);

    const condition = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId, number: '104', capacity: 2, condition: 'RENOVATION' },
    });
    expectStatus(condition, 400);
  });

  await check('ручное occupancy в POST → 422 BUSINESS_RULE_VIOLATION (§7.4 ТЗ)', async () => {
    const res = await api('POST', '/rooms', {
      token: adminToken,
      body: { floorId, number: '105', capacity: 4, occupancy: 'FULL' },
    });
    expectStatus(res, 422);
    if (errorCode(res) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`code=${errorCode(res)}`);
    const row = scalar(TEMP_DB, `SELECT count(*) FROM "Room" WHERE number='105';`);
    if (row !== '0') throw new Error('комната всё же создана');
  });

  await check('ручное occupancy в PATCH → 422, данные не изменены', async () => {
    const res = await api('PATCH', `/rooms/${roomId}`, {
      token: adminToken,
      body: { capacity: 4, occupancy: 'FULL' },
    });
    expectStatus(res, 422);
    if (errorCode(res) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`code=${errorCode(res)}`);
    const row = scalar(TEMP_DB, `SELECT capacity FROM "Room" WHERE id='${roomId}';`);
    if (row !== '4') throw new Error(`capacity изменилась: ${row}`);
  });

  await check('COMMANDANT: POST/PATCH /rooms → 403 (R-D-49)', async () => {
    const create = await api('POST', '/rooms', {
      token: cmdToken,
      body: { floorId, number: '200', capacity: 2 },
    });
    expectStatus(create, 403);
    const patch = await api('PATCH', `/rooms/${roomId}`, {
      token: cmdToken,
      body: { condition: 'CLOSED' },
    });
    expectStatus(patch, 403);
    const row = scalar(TEMP_DB, `SELECT condition FROM "Room" WHERE id='${roomId}';`);
    if (row !== 'AVAILABLE') throw new Error(`condition изменилась: ${row}`);
  });

  await check('ADMIN: PATCH condition → 200 и сохраняется (валидация enum)', async () => {
    const res = await api('PATCH', `/rooms/${roomId}`, {
      token: adminToken,
      body: { condition: 'MAINTENANCE' },
    });
    expectStatus(res, 200);
    if (res.body?.data?.condition !== 'MAINTENANCE') throw new Error('состояние не сохранилось');
    const back = await api('PATCH', `/rooms/${roomId}`, {
      token: adminToken,
      body: { condition: 'AVAILABLE' },
    });
    expectStatus(back, 200);
  });

  await check('GET /rooms: фильтры occupancy/condition/search и сортировка', async () => {
    const all = await api('GET', '/rooms?limit=50', { token: cmdToken });
    expectStatus(all, 200);
    if (all.body?.data?.length !== 2) throw new Error(`найдено ${all.body?.data?.length}`);
    if (all.body.data.some((r) => r.occupancy !== 'AVAILABLE' || r.occupiedCount !== 0)) {
      throw new Error('до Э6 занятость должна быть 0 (реальное состояние)');
    }

    const byOccupancy = await api(
      'GET',
      `/rooms?${encodeURIComponent('filter[occupancy]')}=FULL`,
      { token: adminToken },
    );
    expectStatus(byOccupancy, 200);
    if (byOccupancy.body?.data?.length !== 0) throw new Error('FULL-комнаты не могут быть до Э6');

    const search = await api('GET', '/rooms?search=101', { token: adminToken });
    expectStatus(search, 200);
    if (search.body?.data?.length !== 2) throw new Error(`search: ${search.body?.data?.length}`);

    const sorted = await api('GET', '/rooms?sort=capacity:desc', { token: adminToken });
    expectStatus(sorted, 200);
    const caps = sorted.body.data.map((r) => r.capacity);
    if (JSON.stringify(caps) !== JSON.stringify([...caps].sort((a, b) => b - a))) {
      throw new Error(`порядок: ${caps.join(',')}`);
    }

    const badOccupancy = await api(
      'GET',
      `/rooms?${encodeURIComponent('filter[occupancy]')}=ZOMBIE`,
      { token: adminToken },
    );
    expectStatus(badOccupancy, 400);
    const badFloor = await api('GET', `/rooms?${encodeURIComponent('filter[floorId]')}=oops`, {
      token: adminToken,
    });
    expectStatus(badFloor, 400);
  });

  console.log('== 9. Карта занятости и карточка комнаты ==');
  await check('GET /buildings/:id/occupancy → этажи и комнаты (§7.5)', async () => {
    const res = await api('GET', `/buildings/${buildingId}/occupancy`, { token: cmdToken });
    expectStatus(res, 200);
    const floors = res.body?.data?.floors ?? [];
    if (floors.length !== 1) throw new Error(`этажей: ${floors.length}`);
    if (floors[0].floorNumber !== 1) throw new Error('не тот этаж');
    const rooms = floors[0].rooms ?? [];
    if (rooms.length !== 1 || rooms[0].number !== '101') throw new Error(`комнаты: ${JSON.stringify(rooms)}`);
    if (rooms[0].occupancy !== 'AVAILABLE' || rooms[0].occupied !== 0) {
      throw new Error(`занятость: ${JSON.stringify(rooms[0])}`);
    }

    const missing = await api('GET', '/buildings/00000000-0000-4000-8000-00000000ffff/occupancy', {
      token: adminToken,
    });
    expectStatus(missing, 404);
  });

  await check('GET /rooms/:id → карточка: жильцы и история пусты до Э6', async () => {
    const res = await api('GET', `/rooms/${roomId}`, { token: cmdToken });
    expectStatus(res, 200);
    const data = res.body?.data ?? {};
    if (data.occupancy !== 'AVAILABLE' || data.occupiedCount !== 0) throw new Error(`занятость: ${data.occupancy}`);
    if (!Array.isArray(data.residents) || data.residents.length !== 0) throw new Error('жильцы не пусты');
    if (!Array.isArray(data.recentAccommodations) || data.recentAccommodations.length !== 0) {
      throw new Error('история не пуста');
    }
    if (data.floorNumber !== 1 || data.buildingName !== 'Корпус А') throw new Error('контекст этажа/корпуса');
    if (!Array.isArray(data.photos)) throw new Error('photos не массив');
  });

  await check('неизвестные id → 404', async () => {
    for (const path of [
      '/dormitories/00000000-0000-4000-8000-00000000ffff',
      '/buildings/00000000-0000-4000-8000-00000000ffff',
      '/floors/00000000-0000-4000-8000-00000000ffff',
      '/rooms/00000000-0000-4000-8000-00000000ffff',
    ]) {
      const res = await api('GET', path, { token: adminToken });
      expectStatus(res, 404);
      if (errorCode(res) !== 'NOT_FOUND') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 10. Отсутствие DELETE структур (R-D-46) ==');
  for (const [name, path, idVar] of [
    ['dormitories', '/dormitories', () => dormId],
    ['buildings', '/buildings', () => buildingId],
    ['floors', '/floors', () => floorId],
    ['rooms', '/rooms', () => roomId],
  ]) {
    await check(`DELETE ${path}/:id → 404, запись существует`, async () => {
      const res = await api('DELETE', `${path}/${idVar()}`, { token: adminToken });
      expectStatus(res, 404);
      const table = { dormitories: 'Dormitory', buildings: 'Building', floors: 'Floor', rooms: 'Room' }[name];
      const n = scalar(TEMP_DB, `SELECT count(*) FROM "${table}" WHERE id='${idVar()}';`);
      if (n !== '1') throw new Error('запись удалена');
    });
  }

  await check('в исходниках нет @Delete для структур (только для фото)', () => {
    const controllers = {
      dormitories: 'dormitories',
      buildings: 'buildings',
      floors: 'floors',
    };
    for (const [dir] of Object.entries(controllers)) {
      const src = readFileSync(
        join(root, 'src', 'backend', 'modules', dir, `${dir}.controller.ts`),
        'utf8',
      );
      if (src.includes('@Delete(')) throw new Error(`@Delete найден в ${dir}.controller.ts`);
    }
    const roomsSrc = readFileSync(
      join(root, 'src', 'backend', 'modules', 'rooms', 'rooms.controller.ts'),
      'utf8',
    );
    const deletes = [...roomsSrc.matchAll(/@Delete\(([^)]*)\)/g)].map((mm) => mm[1].trim());
    if (deletes.length !== 1 || !deletes[0].includes('photos')) {
      throw new Error(`ожидался только @Delete фото, найдено: ${JSON.stringify(deletes)}`);
    }
  });

  console.log('== 11. Фотографии (R-D-36/47/50) ==');
  await check('COMMANDANT: POST /rooms/:id/photos → 403', async () => {
    const res = await api('POST', `/rooms/${roomId}/photos`, {
      token: cmdToken,
      body: { originalFileName: 'scan.png', mimeType: 'image/png', data: PNG_BASE64 },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('ADMIN: неверная сигнатура → 400, файла и записи нет', async () => {
    const res = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: 'fake.png', mimeType: 'image/png', data: FAKE_PNG_BASE64 },
    });
    expectStatus(res, 400);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "RoomPhoto" WHERE "roomId"='${roomId}';`);
    if (n !== '0') throw new Error('запись создана');
  });

  await check('ADMIN: недопустимый MIME (pdf) и путь в имени → 400', async () => {
    const mime = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: 'doc.pdf', mimeType: 'application/pdf', data: PNG_BASE64 },
    });
    expectStatus(mime, 400);
    const name = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: '../escape.png', mimeType: 'image/png', data: PNG_BASE64 },
    });
    expectStatus(name, 400);
  });

  await check('ADMIN: файл > 10 МБ → 413 (R-D-36)', async () => {
    const big = Buffer.alloc(10 * 1024 * 1024 + 1, 0x41).toString('base64');
    const res = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: 'big.png', mimeType: 'image/png', data: big },
    });
    expectStatus(res, 413);
    if (errorCode(res) !== 'PAYLOAD_TOO_LARGE') throw new Error(`code=${errorCode(res)}`);
  });

  let photoId = '';
  let photoPath = '';
  await check('ADMIN: валидная загрузка → 201, файл на диске в storage/', async () => {
    const res = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: 'фото.png', mimeType: 'image/png', data: PNG_BASE64, isMain: true },
    });
    expectStatus(res, 201);
    photoId = res.body?.data?.id;
    photoPath = res.body?.data?.filePath;
    if (!photoId || !photoPath) throw new Error('нет id/filePath');
    if (!photoPath.startsWith(`room-photos/${roomId}/`)) throw new Error(`filePath: ${photoPath}`);
    if (res.body?.data?.isMain !== true) throw new Error('isMain не сохранён');
    if (res.body?.data?.sizeBytes !== '12') throw new Error(`sizeBytes: ${res.body?.data?.sizeBytes}`);
    const abs = join(TEMP_DATA_DIR, 'storage', ...photoPath.split('/'));
    if (!existsSync(abs)) throw new Error(`файл не найден: ${abs}`);
  });

  await check('второе фото с isMain=true → предыдущее main снимается', async () => {
    const res = await api('POST', `/rooms/${roomId}/photos`, {
      token: adminToken,
      body: { originalFileName: 'второе.jpg', mimeType: 'image/jpeg', data: JPEG_BASE64, isMain: true },
    });
    expectStatus(res, 201);
    const secondId = res.body?.data?.id;

    const card = await api('GET', `/rooms/${roomId}`, { token: adminToken });
    expectStatus(card, 200);
    const photos = card.body?.data?.photos ?? [];
    if (photos.length !== 2) throw new Error(`фото: ${photos.length}`);
    const mains = photos.filter((p) => p.isMain);
    if (mains.length !== 1 || mains[0].id !== secondId) {
      throw new Error(`main: ${JSON.stringify(photos.map((p) => [p.id, p.isMain]))}`);
    }

    const back = await api('PATCH', `/rooms/${roomId}/photos/${photoId}`, {
      token: adminToken,
      body: { isMain: true },
    });
    expectStatus(back, 200);
    const card2 = await api('GET', `/rooms/${roomId}`, { token: adminToken });
    const mains2 = (card2.body?.data?.photos ?? []).filter((p) => p.isMain);
    if (mains2.length !== 1 || mains2[0].id !== photoId) throw new Error('main не вернулся');

    await api('DELETE', `/rooms/${roomId}/photos/${secondId}`, { token: adminToken });
  });

  await check('PATCH фото { isMain: false } → 400 (снятие main не поддерживается)', async () => {
    const res = await api('PATCH', `/rooms/${roomId}/photos/${photoId}`, {
      token: adminToken,
      body: { isMain: false },
    });
    expectStatus(res, 400);
  });

  await check('COMMANDANT: DELETE фото → 403, фото осталось', async () => {
    const res = await api('DELETE', `/rooms/${roomId}/photos/${photoId}`, { token: cmdToken });
    expectStatus(res, 403);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "RoomPhoto" WHERE id='${photoId}';`);
    if (n !== '1') throw new Error('фото удалено');
  });

  await check('ADMIN: DELETE фото → 200, запись и файл удалены', async () => {
    const res = await api('DELETE', `/rooms/${roomId}/photos/${photoId}`, { token: adminToken });
    expectStatus(res, 200);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "RoomPhoto" WHERE id='${photoId}';`);
    if (n !== '0') throw new Error('запись осталась');
    const abs = join(TEMP_DATA_DIR, 'storage', ...photoPath.split('/'));
    if (existsSync(abs)) throw new Error('файл остался');
  });

  await check('фото неизвестной комнаты/фото → 404', async () => {
    const room = await api('POST', '/rooms/00000000-0000-4000-8000-00000000ffff/photos', {
      token: adminToken,
      body: { originalFileName: 'x.png', mimeType: 'image/png', data: PNG_BASE64 },
    });
    expectStatus(room, 404);
    const photo = await api('DELETE', `/rooms/${roomId}/photos/00000000-0000-4000-8000-00000000ffff`, {
      token: adminToken,
    });
    expectStatus(photo, 404);
  });

  console.log('== 12. AuditLog ==');
  await check('audit: CREATE для всех четырёх уровней', async () => {
    for (const action of ['DORMITORY_CREATE', 'BUILDING_CREATE', 'FLOOR_CREATE', 'ROOM_CREATE']) {
      const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='${action}';`);
      if (Number(n) < 1) throw new Error(`${action}=${n}`);
    }
  });

  await check('audit: ROOM_UPDATE ≥ 1', async () => {
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='ROOM_UPDATE';`);
    if (Number(n) < 1) throw new Error(`update=${n}`);
  });

  await check('audit: ROOM_PHOTO_UPLOAD ≥ 1, ROOM_PHOTO_DELETE ≥ 1', async () => {
    const up = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='ROOM_PHOTO_UPLOAD';`);
    const del = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='ROOM_PHOTO_DELETE';`);
    if (Number(up) < 1) throw new Error(`upload=${up}`);
    if (Number(del) < 1) throw new Error(`delete=${del}`);
  });

  await check('audit: ROOM_PHOTO_SET_MAIN ≥ 1', async () => {
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='ROOM_PHOTO_SET_MAIN';`);
    if (Number(n) < 1) throw new Error(`setMain=${n}`);
  });

  await check('audit: без событий студентов (Э5 их не трогает)', async () => {
    const stray = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action LIKE 'STUDENT_%';`);
    if (stray !== '0') throw new Error(`лишние события: ${stray}`);
  });
}

// ---------- уборка ----------

console.log('== 13. Уборка ==');
killBackend();
await new Promise((r) => setTimeout(r, 500));
psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`);
mustOk('DROP временной БД', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
try {
  rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  record('временный каталог фото удалён', true);
} catch (e) {
  record('временный каталог фото удалён', false, String(e));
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
console.log('КП-3 (Э5): иерархия структур, права, DTO, занятость и фото работают.');
