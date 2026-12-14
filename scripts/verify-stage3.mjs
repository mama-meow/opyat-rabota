/**
 * КП-3 (DEVELOPMENT_PLAN §Э3): авторизация, роли, защита последнего ADMIN.
 *   1. Временная БД dormitory_stage3_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3399);
 *   3. Сценарии: setup первого админа, вход/ошибки, /auth/me, RolesGuard
 *      (403 для C на /users), смена пароля с отзывом токенов, users CRUD,
 *      деактивация и 409 последнего администратора (в т.ч. конкурентная),
 *      audit-записи;
 *   4. Остановка Backend, удаление временной БД.
 * Запуск: npm run verify:stage3
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage3_verify';
const PORT = process.env.STAGE3_PORT || '3399';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;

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
    signal: AbortSignal.timeout(5000),
  });
  let data;
  try {
    data = await res.json();
  } catch {
    data = undefined;
  }
  return { status: res.status, body: data };
}

/** Проверка HTTP-сценария: статус + опциональные проверки тела. */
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
    throw new Error(`ожидался HTTP ${expected}, получен ${res.status}: ${JSON.stringify(res.body)?.slice(0, 200)}`);
  }
}

function errorCode(res) {
  return res.body?.error?.code;
}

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
    APP_VERSION: '0.1.0-stage3',
    DORMITORY_DATA_DIR: dataDir,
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
let cmdUserId = '';
let adminId = '';

if (backendUp) {
  console.log('== 4. Setup и вход ==');
  await check('GET /setup/status → needsSetup=true', async () => {
    const res = await api('GET', '/setup/status');
    expectStatus(res, 200);
    if (res.body?.data?.needsSetup !== true) throw new Error('ожидался needsSetup=true');
  });

  await check('POST /setup/first-admin → 201, без passwordHash', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp3_admin', password: 'AdminPass123', fullName: 'KP3 Admin' },
    });
    expectStatus(res, 201);
    adminId = res.body?.data?.id;
    if (!adminId) throw new Error('нет id созданного администратора');
    if (JSON.stringify(res.body).includes('passwordHash')) throw new Error('passwordHash в ответе');
    if (res.body?.data?.role !== 'ADMIN') throw new Error('роль не ADMIN');
  });

  await check('повторный setup → 409 (админ уже создан)', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp3_admin2', password: 'AdminPass123' },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('вход несуществующего пользователя → 401, единое сообщение', async () => {
    const res = await api('POST', '/auth/login', { body: { username: 'no_such_user', password: 'Whatever123' } });
    expectStatus(res, 401);
    if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`code=${errorCode(res)}`);
    if (res.body?.error?.message !== 'Неверное имя пользователя или пароль.') {
      throw new Error(`сообщение: ${res.body?.error?.message}`);
    }
  });

  await check('неверный пароль → 401, то же сообщение (без деталей)', async () => {
    const res = await api('POST', '/auth/login', { body: { username: 'kp3_admin', password: 'WrongPass1' } });
    expectStatus(res, 401);
    if (res.body?.error?.message !== 'Неверное имя пользователя или пароль.') {
      throw new Error(`сообщение: ${res.body?.error?.message}`);
    }
  });

  await check('вход ADMIN → 200, accessToken, expiresIn=43200', async () => {
    const res = await api('POST', '/auth/login', { body: { username: 'kp3_admin', password: 'AdminPass123' } });
    expectStatus(res, 200);
    const data = res.body?.data;
    if (!data?.accessToken) throw new Error('нет accessToken');
    if (data.expiresIn !== 43200) throw new Error(`expiresIn=${data.expiresIn}`);
    if (data.user?.role !== 'ADMIN') throw new Error(`роль=${data.user?.role}`);
    adminToken = data.accessToken;
  });

  await check('GET /auth/me с токеном → 200', async () => {
    const res = await api('GET', '/auth/me', { token: adminToken });
    expectStatus(res, 200);
    if (res.body?.data?.id !== adminId) throw new Error('id не совпадает');
  });

  await check('GET /auth/me без токена → 401', async () => {
    const res = await api('GET', '/auth/me');
    expectStatus(res, 401);
    if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`code=${errorCode(res)}`);
  });

  console.log('== 5. Пользователи и роли ==');
  await check('POST /users → COMMANDANT, 201, без hash', async () => {
    const res = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp3_cmd', password: 'CmdPass1234', fullName: 'KP3 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(res, 201);
    cmdUserId = res.body?.data?.id;
    if (res.body?.data?.role !== 'COMMANDANT') throw new Error('роль не COMMANDANT');
    if (res.body?.data?.isActive !== true) throw new Error('isActive не true');
    if (JSON.stringify(res.body).includes('passwordHash')) throw new Error('passwordHash в ответе');
  });

  await check('дубль username → 409', async () => {
    const res = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp3_cmd', password: 'CmdPass1234', role: 'COMMANDANT' },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
  });

  await check('создание: username < 3 → 400 VALIDATION_ERROR', async () => {
    const res = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'ab', password: 'CmdPass1234', role: 'COMMANDANT' },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('вход COMMANDANT → 200, роль COMMANDANT', async () => {
    const res = await api('POST', '/auth/login', { body: { username: 'kp3_cmd', password: 'CmdPass1234' } });
    expectStatus(res, 200);
    if (res.body?.data?.user?.role !== 'COMMANDANT') throw new Error('роль не COMMANDANT');
    cmdToken = res.body.data.accessToken;
  });

  await check('COMMANDANT: GET /users → 403 FORBIDDEN', async () => {
    const res = await api('GET', '/users', { token: cmdToken });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('COMMANDANT: GET /auth/me → 200', async () => {
    const res = await api('GET', '/auth/me', { token: cmdToken });
    expectStatus(res, 200);
    if (res.body?.data?.role !== 'COMMANDANT') throw new Error('роль не COMMANDANT');
  });

  await check('ADMIN: GET /users → 200, список с meta', async () => {
    const res = await api('GET', '/users?page=1&limit=10', { token: adminToken });
    expectStatus(res, 200);
    if (!Array.isArray(res.body?.data)) throw new Error('data не массив');
    if (res.body?.data?.length < 2) throw new Error(`ожидалось ≥2, получено ${res.body?.data?.length}`);
    const meta = res.body?.meta;
    if (!meta || meta.page !== 1 || meta.limit !== 10 || typeof meta.total !== 'number') {
      throw new Error(`meta: ${JSON.stringify(meta)}`);
    }
    if (res.body.data.some((u) => 'passwordHash' in u)) throw new Error('passwordHash в списке');
  });

  await check('ADMIN: GET /users?filter[role]=COMMANDANT → только C', async () => {
    const res = await api('GET', `/users?${encodeURIComponent('filter[role]')}=COMMANDANT`, {
      token: adminToken,
    });
    expectStatus(res, 200);
    if (!Array.isArray(res.body?.data) || res.body.data.length < 1) throw new Error('список пуст');
    if (res.body.data.some((u) => u.role !== 'COMMANDANT')) throw new Error('лишняя роль в ответе');
  });

  await check('ADMIN: GET /users/:id → 200; неизвестный uuid → 404', async () => {
    const ok = await api('GET', `/users/${cmdUserId}`, { token: adminToken });
    expectStatus(ok, 200);
    if (ok.body?.data?.username !== 'kp3_cmd') throw new Error('не тот пользователь');
    const missing = await api('GET', '/users/00000000-0000-4000-8000-00000000ffff', { token: adminToken });
    expectStatus(missing, 404);
  });

  console.log('== 6. Смена пароля и отзыв токенов ==');
  await check('change-password: неверный текущий → 401', async () => {
    const res = await api('POST', '/auth/change-password', {
      token: adminToken,
      body: { currentPassword: 'Nope12345', newPassword: 'AdminPass999' },
    });
    expectStatus(res, 401);
  });

  await check('change-password: короткий новый пароль → 400', async () => {
    const res = await api('POST', '/auth/change-password', {
      token: adminToken,
      body: { currentPassword: 'AdminPass123', newPassword: 'short' },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('change-password: 200; старый токен → 401; новый пароль работает', async () => {
    const res = await api('POST', '/auth/change-password', {
      token: adminToken,
      body: { currentPassword: 'AdminPass123', newPassword: 'AdminPass999' },
    });
    expectStatus(res, 200);

    const oldMe = await api('GET', '/auth/me', { token: adminToken });
    expectStatus(oldMe, 401);

    const relogin = await api('POST', '/auth/login', {
      body: { username: 'kp3_admin', password: 'AdminPass999' },
    });
    expectStatus(relogin, 200);
    adminToken = relogin.body.data.accessToken;
  });

  await check('ADMIN: reset-password для C → 200, токен C отозван, новый пароль работает', async () => {
    const res = await api('POST', `/users/${cmdUserId}/reset-password`, {
      token: adminToken,
      body: { newPassword: 'NewCmdPass456' },
    });
    expectStatus(res, 200);

    const oldMe = await api('GET', '/auth/me', { token: cmdToken });
    expectStatus(oldMe, 401);

    const relogin = await api('POST', '/auth/login', {
      body: { username: 'kp3_cmd', password: 'NewCmdPass456' },
    });
    expectStatus(relogin, 200);
    cmdToken = relogin.body.data.accessToken;
  });

  await check('POST /auth/logout → 200', async () => {
    const res = await api('POST', '/auth/logout', { token: adminToken });
    expectStatus(res, 200);
  });

  console.log('== 7. Деактивация и защита последнего ADMIN (R-D-38) ==');
  const roleIdCommandant = scalar(TEMP_DB, `SELECT id FROM "Role" WHERE code='COMMANDANT';`);
  const roleIdAdmin = scalar(TEMP_DB, `SELECT id FROM "Role" WHERE code='ADMIN';`);

  let admin2Id = '';
  await check('создание второго администратора → 201', async () => {
    const res = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp3_admin2', password: 'AdminPass123', role: 'ADMIN' },
    });
    expectStatus(res, 201);
    admin2Id = res.body.data.id;
  });

  await check('деактивация второго админа → 200 (первый активен)', async () => {
    const res = await api('PATCH', `/users/${admin2Id}`, {
      token: adminToken,
      body: { isActive: false },
    });
    expectStatus(res, 200);
    if (res.body?.data?.isActive !== false) throw new Error('isActive не false');
  });

  await check('вход в деактивированную запись → 403 FORBIDDEN', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp3_admin2', password: 'AdminPass123' },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('деактивация последнего активного ADMIN → 409 CONFLICT', async () => {
    const res = await api('PATCH', `/users/${adminId}`, {
      token: adminToken,
      body: { isActive: false },
    });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
    if (!String(res.body?.error?.message).includes('последнего активного администратора')) {
      throw new Error(`сообщение: ${res.body?.error?.message}`);
    }
    const still = scalar(TEMP_DB, `SELECT "isActive" FROM "User" WHERE id='${adminId}';`);
    if (still !== 't') throw new Error('пользователь всё же деактивирован');
  });

  await check('перевод последнего активного ADMIN в COMMANDANT → 409', async () => {
    const res = await api('PATCH', `/users/${adminId}`, {
      token: adminToken,
      body: { roleId: roleIdCommandant },
    });
    expectStatus(res, 409);
    const role = scalar(TEMP_DB, `SELECT "roleId" FROM "User" WHERE id='${adminId}';`);
    if (role !== roleIdAdmin) throw new Error('роль всё же изменена');
  });

  console.log('== 8. Конкурентная деактивация двух администраторов ==');
  let admin3Id = '';
  let admin4Id = '';
  await check('создание admin3 и admin4 → 201', async () => {
    for (const username of ['kp3_admin3', 'kp3_admin4']) {
      const res = await api('POST', '/users', {
        token: adminToken,
        body: { username, password: 'AdminPass123', role: 'ADMIN' },
      });
      expectStatus(res, 201);
      if (username === 'kp3_admin3') admin3Id = res.body.data.id;
      else admin4Id = res.body.data.id;
    }
  });

  await check('деактивация admin4 → 200 (остаются admin1 и admin3)', async () => {
    const res = await api('PATCH', `/users/${admin4Id}`, {
      token: adminToken,
      body: { isActive: false },
    });
    expectStatus(res, 200);
  });

  await check('параллельная деактивация admin1 и admin3 → ровно один 409, активный админ остаётся', async () => {
    // Каждый PATCH идёт токеном своей цели: токен умирает вместе с деактивацией
    // владельца, поэтому при любом порядке выполнения второй запрос остаётся
    // валидным и упирается в защиту последнего активного ADMIN (R-D-38).
    const login3 = await api('POST', '/auth/login', {
      body: { username: 'kp3_admin3', password: 'AdminPass123' },
    });
    expectStatus(login3, 200);
    const admin3Token = login3.body.data.accessToken;
    const [r1, r3] = await Promise.all([
      api('PATCH', `/users/${adminId}`, { token: adminToken, body: { isActive: false } }),
      api('PATCH', `/users/${admin3Id}`, { token: admin3Token, body: { isActive: false } }),
    ]);
    const statuses = [r1.status, r3.status].sort((a, b) => a - b).join(',');
    if (statuses !== '200,409') throw new Error(`статусы: ${r1.status}, ${r3.status}`);
    const active = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "User" WHERE "roleId"='${roleIdAdmin}' AND "isActive"=true;`,
    );
    if (active !== '1') throw new Error(`активных админов: ${active}`);
  });

  console.log('== 9. AuditLog ==');
  await check('audit: SETUP_FIRST_ADMIN = 1', async () => {
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='SETUP_FIRST_ADMIN';`);
    if (n !== '1') throw new Error(`получено ${n}`);
  });
  await check('audit: AUTH_LOGIN success ≥ 1, failure ≥ 3', async () => {
    const ok = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='AUTH_LOGIN' AND "newValues"->>'success'='true';`);
    const fail = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='AUTH_LOGIN' AND "newValues"->>'success'='false';`);
    if (Number(ok) < 1) throw new Error(`success=${ok}`);
    if (Number(fail) < 3) throw new Error(`failure=${fail}`);
  });
  await check('audit: AUTH_CHANGE_PASSWORD ≥ 1, USER_RESET_PASSWORD ≥ 1, USER_CREATE ≥ 4', async () => {
    const ch = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='AUTH_CHANGE_PASSWORD';`);
    const rs = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='USER_RESET_PASSWORD';`);
    const cr = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='USER_CREATE';`);
    if (Number(ch) < 1) throw new Error(`change=${ch}`);
    if (Number(rs) < 1) throw new Error(`reset=${rs}`);
    if (Number(cr) < 4) throw new Error(`create=${cr}`);
  });
  await check('audit: деактивация зафиксирована (USER_UPDATE isActive=false)', async () => {
    const n = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "AuditLog" WHERE action='USER_UPDATE' AND "newValues"->>'isActive'='false';`,
    );
    if (Number(n) < 1) throw new Error(`получено ${n}`);
  });
  await check('audit: пароли не попадают в newValues', async () => {
    const n = scalar(
      TEMP_DB,
      `SELECT count(*) FROM "AuditLog" WHERE "newValues"::text ~ 'AdminPass|CmdPass|NewCmdPass';`,
    );
    if (n !== '0') throw new Error(`найдено записей: ${n}`);
  });
}

// ---------- уборка ==

console.log('== 10. Уборка ==');
killBackend();
await new Promise((r) => setTimeout(r, 500));
psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`);
mustOk('DROP временной БД', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));

// ---------- итог ----------

const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок пройдено.`);
if (failed.length > 0) {
  console.log('Провалены:');
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
  if (backendLog) console.log(`Лог Backend (последние 1200 символов):\n${backendLog.slice(-1200)}`);
  process.exit(1);
}
console.log('КП-3: вход, RolesGuard, отзыв токенов и защита последнего ADMIN работают.');
