/**
 * КП-5 (DEVELOPMENT_PLAN §Э7): финансовый контур —
 * тариф → начисление → платёж → долг → корректировка.
 *   1. Временная БД dormitory_stage7_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3400)
 *      и временном DORMITORY_DATA_DIR;
 *   3. Сценарии (таблица тестов ТЗ, строки 5–7, 9, 12):
 *      №5 повторное начисление за период без дублей (генерация ×2),
 *      №6 частичная оплата уменьшает задолженность,
 *      №7 архивирование не удаляет платежи/начисления,
 *      №9 ошибочный платёж корректируется с сохранением истории,
 *      №12 сбой генерации не оставляет частичных операций (полный откат),
 *      плюс: тарифы (создание/чтение/права), идемпотентность (R-D-56:
 *      без ключа → 400, повтор → сохранённый ответ, другое тело → 409,
 *      конкурентные повторы без дублей), права R-D-59 (C против A),
 *      закрытый период блокирует операции (422) + reopen, корректировки
 *      с лимитами R-D-65, аналитика R-D-61, audit-события.
 *   4. Остановка Backend, удаление временной БД и временного каталога.
 * Запуск: npm run verify:stage7
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage7_verify';
const PORT = process.env.STAGE7_PORT || '3400';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage7_data');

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

/** Даты финансовых операций: сентябрь/октябрь2026 завершены (сегодня позже). */
const SEP = '2026-09';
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
    APP_VERSION: '0.1.0-stage7',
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
let floorId = '';

const chargesCount = () => Number(scalar(TEMP_DB, 'SELECT count(*) FROM "finance"."Charge";'));
const paymentsCount = () => Number(scalar(TEMP_DB, 'SELECT count(*) FROM "finance"."Payment";'));

if (backendUp) {
  console.log('== 4. Setup, вход, пользователи, 401 ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp7_admin', password: 'AdminPass123', fullName: 'KP7 Admin' },
    });
    expectStatus(res, 201);
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp7_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp7_cmd', password: 'CmdPass1234', fullName: 'KP7 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp7_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  await check('без токена → 401 (чтение и операции)', async () => {
    for (const [method, path, body] of [
      ['GET', '/charges'],
      ['GET', '/payments'],
      ['GET', '/tariffs'],
      ['POST', '/charges', { studentId: UNKNOWN_ID, amount: '100', periodStart: CHECKIN, periodEnd: CHECKIN, reason: 'x' }],
      ['POST', '/payments', { studentId: UNKNOWN_ID, amount: '100', paymentDate: CHECKIN, paymentMethod: 'CASH' }],
      ['GET', '/finance/analytics'],
    ]) {
      const res = await api(method, path, { body });
      expectStatus(res, 401);
      if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`${path}: code=${errorCode(res)}`);
    }
  });

  console.log('== 5. Структуры, студенты, заселения ==');
  await check('иерархия: общежитие, этаж, комнаты 101/102', async () => {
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

    const floor = await api('POST', '/floors', {
      token: adminToken,
      body: { buildingId: building.body.data.id, floorNumber: 1, name: 'Первый' },
    });
    expectStatus(floor, 201);
    floorId = floor.body.data.id;

    for (const [number, capacity] of [
      ['101', 2],
      ['102', 1],
    ]) {
      const room = await api('POST', '/rooms', {
        token: adminToken,
        body: { floorId, number, capacity },
      });
      expectStatus(room, 201);
      rooms[number] = room.body.data.id;
    }
  });

  await check('3 студента → 201', async () => {
    for (let i = 1; i <= 3; i += 1) {
      const res = await api('POST', '/students', {
        token: adminToken,
        body: { lastName: `Студент${i}`, firstName: `Иван${i}` },
      });
      expectStatus(res, 201);
      students.push(res.body.data.id);
    }
    if (students.length !== 3 || !students.every((id) => UUID_RE.test(id))) {
      throw new Error(`студенты: ${students.length}`);
    }
  });

  const [s1, s2, s3] = students;

  await check('заселение s1,s2 → комната 101; s3 → 102 (2026-09-01)', async () => {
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

  console.log('== 6. Тарифы: создание A, чтение A/C, C без мутаций ==');
  await check('GET /tariffs (пусто) → 200 для A и C', async () => {
    for (const token of [adminToken, cmdToken]) {
      const res = await api('GET', '/tariffs', { token });
      expectStatus(res, 200);
      if ((res.body.data ?? []).length !== 0) throw new Error('список не пуст');
    }
  });

  await check('C: POST /tariffs → 403 (R-D-59)', async () => {
    const res = await api('POST', '/tariffs', {
      token: cmdToken,
      body: { name: 'Запрещённый', amount: '100.00', validFrom: CHECKIN },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  let individualTariff = '';
  await check('A: индивидуальный тариф s1 → 201', async () => {
    const res = await api('POST', '/tariffs', {
      token: adminToken,
      body: {
        name: 'Индивидуальный (студент 1)',
        amount: '3000.00',
        validFrom: CHECKIN,
        studentId: s1,
        description: 'Индивидуальный тариф по договору',
      },
    });
    expectStatus(res, 201);
    individualTariff = res.body.data.id;
    if (res.body.data.amount !== '3000.00') throw new Error(`amount=${res.body.data.amount}`);
  });

  console.log('== 7. №12: сбой генерации → полный откат (0 начислений) ==');
  await check('generate2026/09 без тарифа для s2,s3 → 422', async () => {
    const res = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 9 },
    });
    expectStatus(res, 422);
    if (errorCode(res) !== 'BUSINESS_RULE_VIOLATION') throw new Error(`code=${errorCode(res)}`);
  });

  await check('в БД0 начислений (транзакция откатилась)', async () => {
    const n = chargesCount();
    if (n !== 0) throw new Error(`charge=${n}`);
  });

  console.log('== 8. №5: генерация и повтор без дублей ==');
  await check('дефолтный тариф → 201', async () => {
    const res = await api('POST', '/tariffs', {
      token: adminToken,
      body: { name: 'Общежитие (дефолтный)', amount: '3000.00', validFrom: CHECKIN, isDefault: true },
    });
    expectStatus(res, 201);
    if (res.body.data.isDefault !== true) throw new Error('isDefault не сохранён');
  });

  await check('generate2026/09 → created=3, skipped=0', async () => {
    const res = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 9 },
    });
    expectStatus(res, 200);
    const d = res.body.data ?? res.body;
    if (d.created !== 3 || d.skipped !== 0) {
      throw new Error(`created=${d.created}, skipped=${d.skipped}`);
    }
  });

  await check('в БД ровно3 начисления (по одному на студента)', async () => {
    const n = chargesCount();
    if (n !== 3) throw new Error(`charge=${n}`);
    const perStudent = scalar(
      TEMP_DB,
      `SELECT count(*) FROM (SELECT "studentId" FROM "finance"."Charge" GROUP BY "studentId" HAVING count(*) > 1) d;`,
    );
    if (Number(perStudent) !== 0) throw new Error('у студента больше одного начисления');
  });

  await check('повтор генерации → created=0, skipped=3, дублей нет', async () => {
    const res = await api('POST', '/charges/generate', {
      token: adminToken,
      body: { year: 2026, month: 9 },
    });
    expectStatus(res, 200);
    const d = res.body.data ?? res.body;
    if (d.created !== 0 || d.skipped !== 3) {
      throw new Error(`created=${d.created}, skipped=${d.skipped}`);
    }
    const n = chargesCount();
    if (n !== 3) throw new Error(`charge=${n}`);
  });

  console.log('== 9. Идемпотентность (R-D-56, КП-5) ==');
  const idemBody = {
    studentId: s1,
    amount: '500.00',
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    reason: 'Идемпотентное начисление (октябрь)',
  };
  const idemKey1 = uuid();

  await check('POST /charges без Idempotency-Key → 400', async () => {
    const res = await api('POST', '/charges', { token: adminToken, body: idemBody });
    expectStatus(res, 400);
  });

  let idemChargeId = '';
  await check('первый запрос с ключом → 201', async () => {
    const res = await api('POST', '/charges', {
      token: adminToken,
      body: idemBody,
      idempotencyKey: idemKey1,
    });
    expectStatus(res, 201);
    idemChargeId = res.body.data.id;
    if (!UUID_RE.test(idemChargeId)) throw new Error(`id=${idemChargeId}`);
  });

  await check('повтор того же ключа и тела → сохранённый ответ (тот же id, +0 записей)', async () => {
    const before = chargesCount();
    const res = await api('POST', '/charges', {
      token: adminToken,
      body: idemBody,
      idempotencyKey: idemKey1,
    });
    expectStatus(res, 201);
    if (res.body.data.id !== idemChargeId) throw new Error(`id=${res.body.data.id} ≠ ${idemChargeId}`);
    const after = chargesCount();
    if (after !== before) throw new Error(`записей стало ${after} (было ${before})`);
  });

  await check('тот же ключ, другое тело → 409 IDEMPOTENCY_CONFLICT', async () => {
    const res = await api('POST', '/charges', {
      token: adminToken,
      body: { ...idemBody, amount: '500.01' },
      idempotencyKey: idemKey1,
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'IDEMPOTENCY_CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('конкурентные повторы одного ключа → ровно одна новая запись', async () => {
    const key = uuid();
    const body = {
      studentId: s2,
      amount: '333.33',
      periodStart: '2026-10-01',
      periodEnd: '2026-10-31',
      reason: 'Конкурентный повтор',
    };
    const before = chargesCount();
    const [a, b] = await Promise.all([
      api('POST', '/charges', { token: adminToken, body, idempotencyKey: key }),
      api('POST', '/charges', { token: adminToken, body, idempotencyKey: key }),
    ]);
    if (a.status !== 201 || b.status !== 201) {
      throw new Error(`статусы: ${a.status}, ${b.status}`);
    }
    if (a.body.data.id !== b.body.data.id) throw new Error('разные id у повторов');
    const after = chargesCount();
    if (after !== before + 1) throw new Error(`создано ${after - before} записей вместо1`);
  });

  console.log('== 10. Права C (R-D-59): чтение ок, мутации → 403 ==');
  await check('C: чтение начислений/платежей/периодов → 200', async () => {
    for (const path of ['/charges', '/payments', '/finance-periods', '/tariffs']) {
      const res = await api('GET', path, { token: cmdToken });
      expectStatus(res, 200);
    }
  });

  await check('C: мутации только A → 403', async () => {
    const cases = [
      ['POST', '/tariffs', { name: 'x', amount: '100.00', validFrom: CHECKIN }],
      ['POST', '/charges', idemBody],
      ['POST', '/charges/generate', { year: 2026, month: 9 }],
      ['POST', '/financial-adjustments', { studentId: s1, type: 'REFUND', amount: '10.00', reason: 'x', adjustmentDate: '2026-09-10' }],
      ['POST', `/payments/${UNKNOWN_ID}/cancel`, { reason: 'x' }],
      ['POST', '/finance-periods/2026/9/close', undefined],
      ['POST', '/finance-periods/2026/9/reopen', undefined],
    ];
    for (const [method, path, body] of cases) {
      const res = await api(method, path, { token: cmdToken, body });
      if (res.status !== 403) throw new Error(`${method} ${path} → ${res.status}`);
      if (errorCode(res) !== 'FORBIDDEN') throw new Error(`${path}: code=${errorCode(res)}`);
    }
    const analytics = await api('GET', '/finance/analytics', { token: cmdToken });
    expectStatus(analytics, 403);
  });

  console.log('== 11. Аналитика #1 (до платежей) ==');
  await check('GET /finance/analytics → 9000 / 0 / 3 / 0', async () => {
    const res = await api('GET', '/finance/analytics?dateFrom=2026-09-01&dateTo=2026-09-30', {
      token: adminToken,
    });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.chargedInPeriod !== '9000.00') throw new Error(`charged=${d.chargedInPeriod}`);
    if (d.paidInPeriod !== '0.00') throw new Error(`paid=${d.paidInPeriod}`);
    if (d.debtorsCount !== 3) throw new Error(`debtors=${d.debtorsCount}`);
    if (d.partiallyPaidCount !== 0) throw new Error(`partial=${d.partiallyPaidCount}`);
  });

  await check('аналитика: кривые даты → 400', async () => {
    const bad = await api('GET', '/finance/analytics?dateFrom=2026-13-99', { token: adminToken });
    expectStatus(bad, 400);
    const swapped = await api('GET', '/finance/analytics?dateFrom=2026-09-30&dateTo=2026-09-01', {
      token: adminToken,
    });
    expectStatus(swapped, 400);
  });

  console.log('== 12. №6: частичная оплата уменьшает задолженность ==');
  let p1Id = '';
  await check('C регистрирует платёж s1 1000 → 201 (авто-FIFO)', async () => {
    const res = await api('POST', '/payments', {
      token: cmdToken,
      body: {
        studentId: s1,
        amount: '1000.00',
        paymentDate: '2026-09-10',
        paymentMethod: 'CASH',
        description: 'Частичная оплата',
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    p1Id = res.body.data.id;
    if (res.body.data.status !== 'POSTED') throw new Error(`status=${res.body.data.status}`);
  });

  await check('долг s1: 3000 − 1000 = 2000 (история за сентябрь)', async () => {
    const res = await api(
      'GET',
      `/students/${s1}/financial-history?${query({ dateFrom: '2026-09-01', dateTo: '2026-09-30' })}`,
      { token: adminToken },
    );
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.totalCharged !== '3000.00') throw new Error(`charged=${d.totalCharged}`);
    if (d.totalPaid !== '1000.00') throw new Error(`paid=${d.totalPaid}`);
    if (d.debt !== '2000.00') throw new Error(`debt=${d.debt}`);
  });

  await check('начисление s1 → paymentStatus=partial, allocated=1000', async () => {
    const list = await api('GET', `/charges?${query({ 'filter[studentId]': s1 })}`, { token: adminToken });
    expectStatus(list, 200);
    const sep = (list.body.data ?? []).find((c) => c.periodStart === `${SEP}-01`);
    if (!sep) throw new Error('сентябрьское начисление не найдено');
    if (sep.paymentStatus !== 'partial') throw new Error(`paymentStatus=${sep.paymentStatus}`);
    if (sep.allocatedAmount !== '1000.00') throw new Error(`allocated=${sep.allocatedAmount}`);
  });

  await check('аналитика: paid=1000, частично оплачивают = 1', async () => {
    const res = await api('GET', '/finance/analytics?dateFrom=2026-09-01&dateTo=2026-09-30', {
      token: adminToken,
    });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.paidInPeriod !== '1000.00') throw new Error(`paid=${d.paidInPeriod}`);
    if (d.partiallyPaidCount !== 1) throw new Error(`partial=${d.partiallyPaidCount}`);
    if (d.debtorsCount !== 3) throw new Error(`debtors=${d.debtorsCount}`);
  });

  console.log('== 13. №9: ошибочный платёж → отмена с сохранением истории ==');
  let p3Id = '';
  await check('A регистрирует платёж s2 500 → 201', async () => {
    const res = await api('POST', '/payments', {
      token: adminToken,
      body: { studentId: s2, amount: '500.00', paymentDate: '2026-09-12', paymentMethod: 'CASH' },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    p3Id = res.body.data.id;
  });

  await check('C: отмена платежа → 403 (только A)', async () => {
    const res = await api('POST', `/payments/${p3Id}/cancel`, {
      token: cmdToken,
      body: { reason: 'Отмена командантом' },
    });
    expectStatus(res, 403);
  });

  const paymentsBeforeCancel = paymentsCount();
  await check('A: отмена → 200, платёж REVERSED, история не удалена', async () => {
    const res = await api('POST', `/payments/${p3Id}/cancel`, {
      token: adminToken,
      body: { reason: 'Ошибочная сумма платежа' },
    });
    expectStatus(res, 200);
    if (res.body.data.status !== 'REVERSED') throw new Error(`status=${res.body.data.status}`);

    // Записи не удаляются (№7/КП-5): тот же count, статус изменён
    const n = paymentsCount();
    if (n !== paymentsBeforeCancel) throw new Error(`payment=${n} (было ${paymentsBeforeCancel})`);
    const status = scalar(TEMP_DB, `SELECT status FROM "finance"."Payment" WHERE id='${p3Id}';`);
    if (status !== 'REVERSED') throw new Error(`статус в БД: ${status}`);

    // Корректировка-эквивалент создана, активных аллокаций нет
    const adjustments = Number(
      scalar(
        TEMP_DB,
        `SELECT count(*) FROM "finance"."FinancialAdjustment" WHERE type='PAYMENT_CANCELLATION' AND "paymentId"='${p3Id}';`,
      ),
    );
    if (adjustments !== 1) throw new Error(`корректировок: ${adjustments}`);
    const active = Number(
      scalar(
        TEMP_DB,
        `SELECT count(*) FROM "finance"."PaymentAllocation" WHERE "paymentId"='${p3Id}' AND status='ACTIVE';`,
      ),
    );
    if (active !== 0) throw new Error(`активных аллокаций: ${active}`);
  });

  await check('отмена повторно → 422 («уже отменён»)', async () => {
    const res = await api('POST', `/payments/${p3Id}/cancel`, {
      token: adminToken,
      body: { reason: 'Повтор' },
    });
    expectStatus(res, 422);
  });

  await check('история s2: платёж не уменьшает долг, корректировка в списке', async () => {
    const res = await api(
      'GET',
      `/students/${s2}/financial-history?${query({ dateFrom: '2026-09-01', dateTo: '2026-09-30' })}`,
      { token: adminToken },
    );
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.totalCharged !== '3000.00') throw new Error(`charged=${d.totalCharged}`);
    if (d.totalPaid !== '0.00') throw new Error(`paid=${d.totalPaid}`);
    if (d.debt !== '3000.00') throw new Error(`debt=${d.debt}`);
    const payment = d.items.find((i) => i.kind === 'PAYMENT');
    if (!payment || payment.debtEffect !== '0') throw new Error(`эффект платежа: ${payment?.debtEffect}`);
    const adj = d.items.find((i) => i.kind === 'ADJUSTMENT');
    if (!adj || adj.debtEffect !== '0') throw new Error(`эффект корректировки: ${adj?.debtEffect}`);
  });

  await check('аналитика: отменённый платёж не в оплате (paid=1000)', async () => {
    const res = await api('GET', '/finance/analytics?dateFrom=2026-09-01&dateTo=2026-09-30', {
      token: adminToken,
    });
    expectStatus(res, 200);
    if (res.body.data.paidInPeriod !== '1000.00') throw new Error(`paid=${res.body.data.paidInPeriod}`);
  });

  console.log('== 14. №7: архивирование не удаляет платежи ==');
  await check('A регистрирует платёж s3 3000 → 201 (полная оплата)', async () => {
    const res = await api('POST', '/payments', {
      token: adminToken,
      body: { studentId: s3, amount: '3000.00', paymentDate: '2026-09-14', paymentMethod: 'BANK_TRANSFER' },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    if (res.body.data.status !== 'POSTED') throw new Error(`status=${res.body.data.status}`);
  });

  let p4Id = '';
  await check('платёж s3 найден в списке (p4Id)', async () => {
    const payments = await api('GET', `/payments?${query({ 'filter[studentId]': s3 })}`, {
      token: adminToken,
    });
    expectStatus(payments, 200);
    const p4 = (payments.body.data ?? [])[0];
    if (!p4) throw new Error('платёж s3 не найден');
    p4Id = p4.id;
  });

  await check('REFUND 100 по платежу s3 → 201 (лимит3000)', async () => {
    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s3,
        type: 'REFUND',
        amount: '100.00',
        reason: 'Возврат части платежа',
        adjustmentDate: '2026-09-16',
        paymentId: p4Id,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    if (res.body.data.type !== 'REFUND') throw new Error(`type=${res.body.data.type}`);
  });

  await check('REFUND больше доступной суммы (5000 > 2900) → 422', async () => {
    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s3,
        type: 'REFUND',
        amount: '5000.00',
        reason: 'Слишком большой возврат',
        adjustmentDate: '2026-09-16',
        paymentId: p4Id,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 422);
  });

  await check('выселение s3 → 200', async () => {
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

  await check('архивирование s3 → 200', async () => {
    const res = await api('POST', `/students/${s3}/archive`, { token: adminToken });
    expectStatus(res, 200);
    if (res.body.data.status !== 'ARCHIVED') throw new Error(`status=${res.body.data.status}`);
  });

  await check('платежи и начисления s3 на месте (не удалены)', async () => {
    const payments = await api('GET', `/payments?${query({ 'filter[studentId]': s3 })}`, {
      token: adminToken,
    });
    expectStatus(payments, 200);
    if ((payments.body.data ?? []).length !== 1) throw new Error('платёж пропал');

    const charges = await api('GET', `/charges?${query({ 'filter[studentId]': s3 })}`, {
      token: adminToken,
    });
    expectStatus(charges, 200);
    const row = (charges.body.data ?? [])[0];
    if (!row) throw new Error('начисление пропало');
    // После возврата100 эффективно оплачено2900 из3000 → частичная оплата
    if (row.paymentStatus !== 'partial') throw new Error(`paymentStatus=${row.paymentStatus}`);
    if (row.allocatedAmount !== '2900.00') throw new Error(`allocated=${row.allocatedAmount}`);
  });

  await check('история s3: записи сохранены, долг100 (после возврата)', async () => {
    const res = await api(
      'GET',
      `/students/${s3}/financial-history?${query({ dateFrom: '2026-09-01', dateTo: '2026-09-30' })}`,
      { token: adminToken },
    );
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.totalPaid !== '3000.00') throw new Error(`paid=${d.totalPaid}`);
    if (d.totalAdjustments !== '100.00') throw new Error(`adj=${d.totalAdjustments}`);
    if (d.debt !== '100.00') throw new Error(`debt=${d.debt}`);
    if ((d.items ?? []).length < 3) throw new Error('история пуста');
  });

  await check('аналитика: paid=3900 (4000 − возврат100), должников=3, частичных=2', async () => {
    const res = await api('GET', '/finance/analytics?dateFrom=2026-09-01&dateTo=2026-09-30', {
      token: adminToken,
    });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.paidInPeriod !== '3900.00') throw new Error(`paid=${d.paidInPeriod}`);
    if (d.debtorsCount !== 3) throw new Error(`debtors=${d.debtorsCount}`);
    // s1 (сентябрь) и s3 (после возврата100) — с неполным погашением
    if (d.partiallyPaidCount !== 2) throw new Error(`partial=${d.partiallyPaidCount}`);
  });

  console.log('== 15. Второй платёж s1 (октябрь) для перераспределения ==');
  let p2Id = '';
  await check('платёж s1 100 (05.10) → 201, аллокация на сентябрь', async () => {
    const res = await api('POST', '/payments', {
      token: adminToken,
      body: { studentId: s1, amount: '100.00', paymentDate: '2026-10-05', paymentMethod: 'CASH' },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    p2Id = res.body.data.id;
  });

  await check('сентябрьское начисление s1: allocated=1100', async () => {
    const list = await api('GET', `/charges?${query({ 'filter[studentId]': s1 })}`, { token: adminToken });
    expectStatus(list, 200);
    const sep = (list.body.data ?? []).find((c) => c.periodStart === `${SEP}-01`);
    if (!sep || sep.allocatedAmount !== '1100.00') throw new Error(`allocated=${sep?.allocatedAmount}`);
  });

  console.log('== 16. Корректировки (A): лимиты R-D-65, история ==');
  let sepChargeS1 = '';
  await check('C: POST /financial-adjustments → 403', async () => {
    const res = await api('POST', '/financial-adjustments', {
      token: cmdToken,
      body: { studentId: s1, type: 'WRITE_OFF', amount: '10.00', reason: 'x', adjustmentDate: '2026-09-18' },
    });
    expectStatus(res, 403);
  });

  await check('CHARGE_CORRECTION 500 → 201, эффективная сумма2500', async () => {
    const list = await api('GET', `/charges?${query({ 'filter[studentId]': s1 })}`, { token: adminToken });
    expectStatus(list, 200);
    const sep = (list.body.data ?? []).find((c) => c.periodStart === `${SEP}-01`);
    if (!sep) throw new Error('начисление не найдено');
    sepChargeS1 = sep.id;

    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s1,
        type: 'CHARGE_CORRECTION',
        amount: '500.00',
        reason: 'Согласовано с заведующим: скидка',
        adjustmentDate: '2026-09-18',
        chargeId: sep.id,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
    if (res.body.data.type !== 'CHARGE_CORRECTION') throw new Error(`type=${res.body.data.type}`);

    const after = await api('GET', `/charges/${sep.id}`, { token: adminToken });
    expectStatus(after, 200);
    if (after.body.data.effectiveAmount !== '2500.00') {
      throw new Error(`effective=${after.body.data.effectiveAmount}`);
    }
  });

  await check('корректировка больше остатка (2000 > 1500) → 422', async () => {
    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s1,
        type: 'CHARGE_CORRECTION',
        amount: '2000.00',
        reason: 'Слишком большая скидка',
        adjustmentDate: '2026-09-18',
        chargeId: sepChargeS1,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 422);
  });

  await check('PAYMENT_CANCELLATION по уже отменённому платежу → 422', async () => {
    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s2,
        type: 'PAYMENT_CANCELLATION',
        amount: '500.00',
        reason: 'Повторная отмена',
        adjustmentDate: '2026-09-18',
        paymentId: p3Id,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 422);
  });

  await check('PAYMENT_REALLOCATION: P2 (100) → октябрьское начисление', async () => {
    const list = await api('GET', `/charges?${query({ 'filter[studentId]': s1 })}`, { token: adminToken });
    expectStatus(list, 200);
    const oct = (list.body.data ?? []).find((c) => c.periodStart === '2026-10-01');
    if (!oct) throw new Error('октябрьское начисление не найдено');

    const res = await api('POST', '/financial-adjustments', {
      token: adminToken,
      body: {
        studentId: s1,
        type: 'PAYMENT_REALLOCATION',
        amount: '100.00',
        reason: 'Платёж за октябрь распределён неверно',
        adjustmentDate: '2026-09-19',
        paymentId: p2Id,
        chargeId: oct.id,
      },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);

    // Старые аллокации P2 на amount сняты, новая — на целевое начисление
    const after = await api('GET', `/charges/${oct.id}`, { token: adminToken });
    expectStatus(after, 200);
    if (after.body.data.allocatedAmount !== '100.00') {
      throw new Error(`oct allocated=${after.body.data.allocatedAmount}`);
    }
    const sepAfter = await api('GET', `/charges/${sepChargeS1}`, { token: adminToken });
    expectStatus(sepAfter, 200);
    if (sepAfter.body.data.allocatedAmount !== '1000.00') {
      throw new Error(`sep allocated=${sepAfter.body.data.allocatedAmount}`);
    }
  });

  console.log('== 17. Аналитика #2 и итоговые долги ==');
  await check('аналитика:8500 / 3900 / 3 / 2', async () => {
    const res = await api('GET', '/finance/analytics?dateFrom=2026-09-01&dateTo=2026-09-30', {
      token: adminToken,
    });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.chargedInPeriod !== '8500.00') throw new Error(`charged=${d.chargedInPeriod}`);
    if (d.paidInPeriod !== '3900.00') throw new Error(`paid=${d.paidInPeriod}`);
    if (d.debtorsCount !== 3) throw new Error(`debtors=${d.debtorsCount}`);
    if (d.partiallyPaidCount !== 2) throw new Error(`partial=${d.partiallyPaidCount}`);
  });

  await check('долг s1: 3500 − 1100 − 500 = 1900', async () => {
    const res = await api('GET', `/students/${s1}/financial-history`, { token: adminToken });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.totalCharged !== '3500.00') throw new Error(`charged=${d.totalCharged}`);
    if (d.totalPaid !== '1100.00') throw new Error(`paid=${d.totalPaid}`);
    if (d.totalAdjustments !== '-500.00') throw new Error(`adj=${d.totalAdjustments}`);
    if (d.debt !== '1900.00') throw new Error(`debt=${d.debt}`);
  });

  await check('долг s3:3000 − 3000 + 100 (REFUND) = 100', async () => {
    const res = await api('GET', `/students/${s3}/financial-history`, { token: adminToken });
    expectStatus(res, 200);
    const d = res.body.data;
    if (d.totalAdjustments !== '100.00') throw new Error(`adj=${d.totalAdjustments}`);
    if (d.debt !== '100.00') throw new Error(`debt=${d.debt}`);
  });

  console.log('== 18. Закрытый период блокирует операции (КП-5) ==');
  await check('close2026/09 → 200, статус CLOSED', async () => {
    const res = await api('POST', '/finance-periods/2026/9/close', { token: adminToken });
    expectStatus(res, 200);
    const list = await api('GET', '/finance-periods', { token: adminToken });
    expectStatus(list, 200);
    const rows = Array.isArray(list.body) ? list.body : (list.body.data ?? []);
    const sep = rows.find((r) => r.year === 2026 && r.month === 9);
    if (!sep || sep.status !== 'CLOSED') throw new Error(`статус: ${sep?.status}`);
  });

  await check('повторное закрытие → 422', async () => {
    const res = await api('POST', '/finance-periods/2026/9/close', { token: adminToken });
    expectStatus(res, 422);
  });

  await check('в закрытом периоде → 422 (начисление/платёж/корректировка/генерация)', async () => {
    const cases = [
      ['POST', '/charges', { studentId: s1, amount: '10.00', periodStart: '2026-09-20', periodEnd: '2026-09-30', reason: 'В закрытом периоде' }],
      ['POST', '/payments', { studentId: s1, amount: '10.00', paymentDate: '2026-09-20', paymentMethod: 'CASH' }],
      ['POST', '/financial-adjustments', { studentId: s1, type: 'WRITE_OFF', amount: '10.00', reason: 'x', adjustmentDate: '2026-09-20', chargeId: sepChargeS1 }],
      ['POST', '/charges/generate', { year: 2026, month: 9 }],
    ];
    for (const [method, path, body] of cases) {
      const res = await api(method, path, { token: adminToken, body, idempotencyKey: uuid() });
      if (res.status !== 422) throw new Error(`${method} ${path} → ${res.status}`);
      if (errorCode(res) !== 'BUSINESS_RULE_VIOLATION') {
        throw new Error(`${path}: code=${errorCode(res)}`);
      }
    }
  });

  await check('reopen → 200, операции снова проходят', async () => {
    const reopen = await api('POST', '/finance-periods/2026/9/reopen', { token: adminToken });
    expectStatus(reopen, 200);
    const res = await api('POST', '/payments', {
      token: adminToken,
      body: { studentId: s2, amount: '50.00', paymentDate: '2026-09-20', paymentMethod: 'CASH' },
      idempotencyKey: uuid(),
    });
    expectStatus(res, 201);
  });

  console.log('== 19. AuditLog ==');
  await check('audit: события финансового модуля ≥ 1', async () => {
    for (const action of [
      'TARIFF_CREATE',
      'CHARGE_CREATE',
      'CHARGE_AUTO_GENERATE',
      'PAYMENT_REGISTER',
      'PAYMENT_CANCEL',
      'ADJUSTMENT_CREATE',
      'FINANCE_PERIOD_CLOSE',
      'FINANCE_PERIOD_REOPEN',
    ]) {
      const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='${action}';`);
      if (Number(n) < 1) throw new Error(`${action}=${n}`);
    }
  });

  await check('audit: нет SQL/стеков в ответах ошибок', async () => {
    const res = await api('GET', '/charges/00000000-0000-4000-8000-00000000ffff', { token: adminToken });
    expectStatus(res, 404);
    const text = JSON.stringify(res.body);
    if (/SELECT |at Object|stack/i.test(text)) throw new Error(text.slice(0, 200));
  });
}

// ---------- уборка ----------

console.log('== 20. Уборка ==');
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
console.log('КП-5 (Э7): тариф → начисление → платёж → долг → корректировка работают.');
