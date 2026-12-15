/**
 * КП-3 (DEVELOPMENT_PLAN §Э4): управление студентами.
 *   1. Временная БД dormitory_stage4_verify: migrate deploy + сид ролей;
 *   2. Запуск собранного Backend на временном DATABASE_URL (порт 3398)
 *      и временном DORMITORY_DATA_DIR (файлы документов не трогают рабочий storage);
 *   3. Сценарии: CRUD, поиск/фильтры/сортировка/пагинация, белый список
 *      PATCH для COMMANDANT (403), архив при активном заселении (409),
 *      archive/restore только ADMIN, отсутствие DELETE, документы
 *      (upload только ADMIN, лимиты/сигнатуры, files на диске), пустое
 *      финансовое состояние (§11.4), audit-события;
 *   4. Остановка Backend, удаление временной БД и временного каталога.
 * Запуск: npm run verify:stage4
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage4_verify';
const PORT = process.env.STAGE4_PORT || '3398';
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TEMP_DATA_DIR = join(tmpdir(), 'dormitory_stage4_data');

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

/** PNG-сигнатура + заполнение (сигнатура — единственное, что проверяет сервис). */
const PNG_BASE64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]).toString('base64');
const FAKE_PNG_BASE64 = Buffer.from('это не png вовсе', 'utf8').toString('base64');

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
    APP_VERSION: '0.1.0-stage4',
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
let adminId = '';
let studentA = ''; // студент с активным заселением (для 409)
let studentB = ''; // студент для документов

if (backendUp) {
  console.log('== 4. Setup, вход, пользователи ==');
  await check('POST /setup/first-admin → 201', async () => {
    const res = await api('POST', '/setup/first-admin', {
      body: { username: 'kp4_admin', password: 'AdminPass123', fullName: 'KP4 Admin' },
    });
    expectStatus(res, 201);
    adminId = res.body?.data?.id;
    if (!adminId) throw new Error('нет id');
  });

  await check('вход ADMIN → 200', async () => {
    const res = await api('POST', '/auth/login', {
      body: { username: 'kp4_admin', password: 'AdminPass123' },
    });
    expectStatus(res, 200);
    adminToken = res.body.data.accessToken;
  });

  await check('создание COMMANDANT → 201 и вход → 200', async () => {
    const created = await api('POST', '/users', {
      token: adminToken,
      body: { username: 'kp4_cmd', password: 'CmdPass1234', fullName: 'KP4 Commandant', role: 'COMMANDANT' },
    });
    expectStatus(created, 201);
    const login = await api('POST', '/auth/login', {
      body: { username: 'kp4_cmd', password: 'CmdPass1234' },
    });
    expectStatus(login, 200);
    cmdToken = login.body.data.accessToken;
  });

  console.log('== 5. Создание студентов (ADMIN и COMMANDANT) ==');
  await check('ADMIN: POST /students → 201 (ФИО обязательны)', async () => {
    const res = await api('POST', '/students', {
      token: adminToken,
      body: {
        lastName: 'Иванов',
        firstName: 'Пётр',
        middleName: 'Сергеевич',
        birthDate: '2004-05-15',
        gender: 'MALE',
        phone: '+7 900 000-00-01',
        studentGroup: 'ИВТ-21',
        faculty: 'Информатика',
      },
    });
    expectStatus(res, 201);
    studentA = res.body?.data?.id;
    if (!studentA) throw new Error('нет id студента');
    if (res.body?.data?.status !== 'ACTIVE') throw new Error('статус не ACTIVE');
    if (res.body?.data?.currentRoom !== null) throw new Error('currentRoom не null');
    if (JSON.stringify(res.body).includes('tariffId')) throw new Error('служебное поле в ответе');
  });

  await check('COMMANDANT: POST /students → 201 (создание разрешено)', async () => {
    const res = await api('POST', '/students', {
      token: cmdToken,
      body: { lastName: 'Петрова', firstName: 'Анна', studentGroup: 'ИВТ-22' },
    });
    expectStatus(res, 201);
    studentB = res.body?.data?.id;
    if (!studentB) throw new Error('нет id студента');
  });

  await check('без фамилии → 400 VALIDATION_ERROR', async () => {
    const res = await api('POST', '/students', {
      token: adminToken,
      body: { firstName: 'Без', lastName: '   ' },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('поле status в POST → 400 (поле не в DTO)', async () => {
    const res = await api('POST', '/students', {
      token: adminToken,
      body: { lastName: 'Хакер', firstName: 'Попытка', status: 'ARCHIVED' },
    });
    expectStatus(res, 400);
    if (errorCode(res) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(res)}`);
  });

  await check('без токена → 401', async () => {
    const res = await api('GET', '/students');
    expectStatus(res, 401);
    if (errorCode(res) !== 'UNAUTHORIZED') throw new Error(`code=${errorCode(res)}`);
  });

  console.log('== 6. Список, поиск, фильтры, сортировка ==');
  await check('GET /students?page=1&limit=1 → meta', async () => {
    const res = await api('GET', '/students?page=1&limit=1', { token: adminToken });
    expectStatus(res, 200);
    if (!Array.isArray(res.body?.data) || res.body.data.length !== 1) throw new Error('не по 1 записи');
    const meta = res.body?.meta;
    if (!meta || meta.page !== 1 || meta.limit !== 1 || meta.total < 2 || meta.totalPages < 2) {
      throw new Error(`meta: ${JSON.stringify(meta)}`);
    }
    if (res.body.data.some((s) => 'tariffId' in s)) throw new Error('служебное поле в списке');
  });

  await check('search по фамилии → только совпадение', async () => {
    const res = await api('GET', '/students?search=Петров', { token: adminToken });
    expectStatus(res, 200);
    if (res.body?.data?.length !== 1) throw new Error(`найдено ${res.body?.data?.length}`);
    if (res.body.data[0].id !== studentB) throw new Error('не тот студент');
  });

  await check('filter[status]=ARCHIVED → пусто (архивных ещё нет)', async () => {
    const res = await api('GET', `/students?${encodeURIComponent('filter[status]')}=ARCHIVED`, {
      token: adminToken,
    });
    expectStatus(res, 200);
    if (res.body?.data?.length !== 0) throw new Error(`найдено ${res.body?.data?.length}`);
  });

  await check('некорректный статус → 400; некорректная сортировка → 400', async () => {
    const bad = await api('GET', `/students?${encodeURIComponent('filter[status]')}=ZOMBIE`, {
      token: adminToken,
    });
    expectStatus(bad, 400);
    const sort = await api('GET', '/students?sort=passwordHash:desc', { token: adminToken });
    expectStatus(sort, 400);
    if (errorCode(sort) !== 'VALIDATION_ERROR') throw new Error(`code=${errorCode(sort)}`);
  });

  console.log('== 7. Инфраструктура и активное заселение (для R-D-40/R-D-44) ==');
  mustOk('SQL: Dormitory/Building/Floor/Room + активное заселение студента A', () =>
    psqlRun(
      TEMP_DB,
      `
      INSERT INTO "Dormitory" (id, name, "createdAt", "updatedAt")
        VALUES (gen_random_uuid(), 'KP4 Dorm', now(), now());
      INSERT INTO "Building" (id, "dormitoryId", name, status, "createdAt", "updatedAt")
        SELECT gen_random_uuid(), id, 'Corpus A', 'ACTIVE', now(), now() FROM "Dormitory" LIMIT 1;
      INSERT INTO "Floor" (id, "buildingId", "floorNumber")
        SELECT gen_random_uuid(), id, 1 FROM "Building" LIMIT 1;
      INSERT INTO "Room" (id, "floorId", number, capacity, condition, "createdAt", "updatedAt")
        SELECT gen_random_uuid(), id, '101', 2, 'AVAILABLE', now(), now() FROM "Floor" LIMIT 1;
      INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "createdAt", "updatedAt")
        SELECT gen_random_uuid(), s.id, r.id, current_date, 'ACTIVE', u.id, now(), now()
          FROM "Student" s, "Room" r, "User" u
         WHERE s.id = '${studentA}' AND u.username = 'kp4_admin'
         LIMIT 1;
      `,
    ),
  );

  await check('search по номеру комнаты находит студента (R-D-44)', async () => {
    const res = await api('GET', '/students?search=101', { token: adminToken });
    expectStatus(res, 200);
    if (res.body?.data?.length !== 1 || res.body.data[0].id !== studentA) {
      throw new Error(`найдено: ${JSON.stringify(res.body?.data?.map((s) => s.id))}`);
    }
    const room = res.body.data[0].currentRoom;
    if (!room || room.roomNumber !== '101' || room.floorNumber !== 1) {
      throw new Error(`currentRoom: ${JSON.stringify(room)}`);
    }
  });

  await check('filter[living]=current → только проживающие; =none → без проживания', async () => {
    const current = await api('GET', `/students?${encodeURIComponent('filter[living]')}=current`, {
      token: adminToken,
    });
    expectStatus(current, 200);
    const ids = (current.body?.data ?? []).map((s) => s.id);
    if (!ids.includes(studentA)) throw new Error('проживающий не найден');
    if (ids.includes(studentB)) throw new Error('непроживающий попал в фильтр');

    const none = await api('GET', `/students?${encodeURIComponent('filter[living]')}=none`, {
      token: adminToken,
    });
    expectStatus(none, 200);
    const noneIds = (none.body?.data ?? []).map((s) => s.id);
    if (!noneIds.includes(studentB)) throw new Error('непроживающий не найден');
    if (noneIds.includes(studentA)) throw new Error('проживающий попал в фильтр');
  });

  await check('сортировка sort=firstName:desc применяется', async () => {
    const res = await api('GET', '/students?sort=firstName:desc', { token: adminToken });
    expectStatus(res, 200);
    const names = (res.body?.data ?? []).map((s) => s.firstName);
    const sorted = [...names].sort().reverse();
    if (JSON.stringify(names) !== JSON.stringify(sorted)) throw new Error(`порядок: ${names.join(', ')}`);
  });

  console.log('== 8. Карточка и PATCH (белый список R-D-39) ==');
  await check('GET /students/:id → 200 + карточка', async () => {
    const res = await api('GET', `/students/${studentA}`, { token: adminToken });
    expectStatus(res, 200);
    if (res.body?.data?.lastName !== 'Иванов') throw new Error('не тот студент');
    const summary = res.body.data.financialSummary;
    if (summary?.debt !== '0.00' || summary?.totalCharged !== '0.00') {
      throw new Error(`финсводка: ${JSON.stringify(summary)}`);
    }
    if (res.body.data.counts?.accommodations !== 1) throw new Error('counts.accommodations != 1');
  });

  await check('GET неизвестный uuid → 404', async () => {
    const res = await api('GET', '/students/00000000-0000-4000-8000-00000000ffff', { token: adminToken });
    expectStatus(res, 404);
    if (errorCode(res) !== 'NOT_FOUND') throw new Error(`code=${errorCode(res)}`);
  });

  await check('COMMANDANT: PATCH разрешённое поле (phone) → 200', async () => {
    const res = await api('PATCH', `/students/${studentB}`, {
      token: cmdToken,
      body: { phone: '+7 900 111-22-33' },
    });
    expectStatus(res, 200);
    if (res.body?.data?.phone !== '+7 900 111-22-33') throw new Error('телефон не изменился');
  });

  await check('COMMANDANT: PATCH запрещённое поле (lastName) → 403, данные не изменены', async () => {
    const res = await api('PATCH', `/students/${studentB}`, {
      token: cmdToken,
      body: { lastName: 'Взломанов' },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
    const checkRes = await api('GET', `/students/${studentB}`, { token: adminToken });
    if (checkRes.body?.data?.lastName !== 'Петрова') throw new Error('фамилия всё же изменена');
  });

  await check('COMMANDANT: PATCH status → 400 (поле не в DTO, статус не меняется)', async () => {
    const res = await api('PATCH', `/students/${studentB}`, {
      token: cmdToken,
      body: { status: 'ARCHIVED' },
    });
    expectStatus(res, 400);
    const checkRes = await api('GET', `/students/${studentB}`, { token: adminToken });
    if (checkRes.body?.data?.status !== 'ACTIVE') throw new Error('статус изменился');
  });

  await check('ADMIN: PATCH любых полей → 200', async () => {
    const res = await api('PATCH', `/students/${studentA}`, {
      token: adminToken,
      body: { lastName: 'Иванов', phone: '+7 900 000-00-01', note: 'Примечание админа' },
    });
    expectStatus(res, 200);
    if (res.body?.data?.note !== 'Примечание админа') throw new Error('note не сохранился');
  });

  await check('PATCH пустое тело → 400', async () => {
    const res = await api('PATCH', `/students/${studentA}`, { token: adminToken, body: {} });
    expectStatus(res, 400);
  });

  console.log('== 9. Архив/восстановление (R-D-40) ==');
  await check('COMMANDANT: archive → 403 (только ADMIN)', async () => {
    const res = await api('POST', `/students/${studentB}/archive`, { token: cmdToken });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('ADMIN: archive при активном заселении → 409, статус не изменился', async () => {
    const res = await api('POST', `/students/${studentA}/archive`, { token: adminToken });
    expectStatus(res, 409);
    if (errorCode(res) !== 'CONFLICT') throw new Error(`code=${errorCode(res)}`);
    const row = scalar(TEMP_DB, `SELECT status FROM "Student" WHERE id='${studentA}';`);
    if (row !== 'ACTIVE') throw new Error(`статус после 409: ${row}`);
  });

  mustOk('SQL: завершение заселения студента A', () =>
    psqlRun(
      TEMP_DB,
      `UPDATE "Accommodation" SET status='COMPLETED', "checkOutDate"=current_date WHERE "studentId"='${studentA}' AND status='ACTIVE';`,
    ),
  );

  await check('ADMIN: archive после выселения → 200 ARCHIVED', async () => {
    const res = await api('POST', `/students/${studentA}/archive`, { token: adminToken });
    expectStatus(res, 200);
    if (res.body?.data?.status !== 'ARCHIVED') throw new Error(`статус: ${res.body?.data?.status}`);
    const row = scalar(TEMP_DB, `SELECT status FROM "Student" WHERE id='${studentA}';`);
    if (row !== 'ARCHIVED') throw new Error(`в БД: ${row}`);
  });

  await check('повторный archive → 409; restore → 200 ACTIVE; повторный restore → 409', async () => {
    const again = await api('POST', `/students/${studentA}/archive`, { token: adminToken });
    expectStatus(again, 409);
    const restored = await api('POST', `/students/${studentA}/restore`, { token: adminToken });
    expectStatus(restored, 200);
    if (restored.body?.data?.status !== 'ACTIVE') throw new Error('не восстановлен');
    const twice = await api('POST', `/students/${studentA}/restore`, { token: adminToken });
    expectStatus(twice, 409);
  });

  await check('COMMANDANT: restore → 403', async () => {
    const res = await api('POST', `/students/${studentB}/restore`, { token: cmdToken });
    expectStatus(res, 403);
  });

  console.log('== 10. Отсутствие DELETE (R-D-41) ==');
  await check('DELETE /students/:id → 404, студент существует', async () => {
    const res = await api('DELETE', `/students/${studentA}`, { token: adminToken });
    expectStatus(res, 404);
    const row = scalar(TEMP_DB, `SELECT count(*) FROM "Student" WHERE id='${studentA}';`);
    if (row !== '1') throw new Error('студент исчез');
  });

  await check('в исходнике students.controller нет @Delete(\':id\')', () => {
    const src = readFileSync(join(root, 'src', 'backend', 'modules', 'students', 'students.controller.ts'), 'utf8');
    if (/@Delete\(\s*':id'\s*\)/.test(src)) throw new Error('маршрут DELETE /students/:id реализован');
    if (!/отсутствует намеренно/i.test(src)) throw new Error('нет комментария об отсутствии DELETE');
  });

  console.log('== 11. Подмодули чтения (реальные данные, пусто до Э6/Э7) ==');
  await check('GET /students/:id/accommodations → история из БД', async () => {
    const res = await api('GET', `/students/${studentA}/accommodations`, { token: cmdToken });
    expectStatus(res, 200);
    if (!Array.isArray(res.body?.data) || res.body.data.length !== 1) throw new Error('нет записи');
    const acc = res.body.data[0];
    if (acc.status !== 'COMPLETED' || acc.roomNumber !== '101' || acc.buildingName !== 'Corpus A') {
      throw new Error(`запись: ${JSON.stringify(acc)}`);
    }
  });

  await check('GET charges/payments → пустые массивы (реальное состояние, не заглушка)', async () => {
    for (const path of ['charges', 'payments', 'financial-history']) {
      const res = await api('GET', `/students/${studentA}/${path}`, { token: adminToken });
      expectStatus(res, 200);
      if (path === 'financial-history') {
        if (!Array.isArray(res.body?.data?.items)) throw new Error('items не массив');
        if (res.body.data.items.length !== 0) throw new Error('items не пуст');
        if (res.body.data.debt !== '0.00') throw new Error(`debt: ${res.body.data.debt}`);
        if (res.body.data.totalCharged !== '0.00') throw new Error(`totalCharged: ${res.body.data.totalCharged}`);
      } else if (!Array.isArray(res.body?.data) || res.body.data.length !== 0) {
        throw new Error(`${path}: ожидался пустой массив`);
      }
    }
  });

  await check('financial-history: dateFrom > dateTo → 400', async () => {
    const res = await api('GET', `/students/${studentA}/financial-history?dateFrom=2026-12-31&dateTo=2026-01-01`, {
      token: adminToken,
    });
    expectStatus(res, 400);
  });

  console.log('== 12. Документы (R-D-43/42/36) ==');
  await check('COMMANDANT: upload → 403', async () => {
    const res = await api('POST', `/students/${studentB}/documents`, {
      token: cmdToken,
      body: { originalFileName: 'scan.png', mimeType: 'image/png', data: PNG_BASE64 },
    });
    expectStatus(res, 403);
    if (errorCode(res) !== 'FORBIDDEN') throw new Error(`code=${errorCode(res)}`);
  });

  await check('ADMIN: неверная сигнатура → 400, файла нет', async () => {
    const res = await api('POST', `/students/${studentB}/documents`, {
      token: adminToken,
      body: { originalFileName: 'fake.png', mimeType: 'image/png', data: FAKE_PNG_BASE64 },
    });
    expectStatus(res, 400);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "StudentDocument" WHERE "studentId"='${studentB}';`);
    if (n !== '0') throw new Error('запись создана');
  });

  await check('ADMIN: недопустимый MIME → 400', async () => {
    const res = await api('POST', `/students/${studentB}/documents`, {
      token: adminToken,
      body: { originalFileName: 'evil.exe', mimeType: 'application/x-msdownload', data: PNG_BASE64 },
    });
    expectStatus(res, 400);
  });

  await check('ADMIN: путь в имени файла → 400', async () => {
    const res = await api('POST', `/students/${studentB}/documents`, {
      token: adminToken,
      body: { originalFileName: '../escape.png', mimeType: 'image/png', data: PNG_BASE64 },
    });
    expectStatus(res, 400);
  });

  let docId = '';
  let docPath = '';
  await check('ADMIN: валидная загрузка → 201, файл на диске в storage/', async () => {
    const res = await api('POST', `/students/${studentB}/documents`, {
      token: adminToken,
      body: { originalFileName: 'паспорт.png', mimeType: 'image/png', data: PNG_BASE64, description: 'Тест' },
    });
    expectStatus(res, 201);
    docId = res.body?.data?.id;
    docPath = res.body?.data?.filePath;
    if (!docId || !docPath) throw new Error('нет id/filePath');
    if (!docPath.startsWith('student-documents/')) throw new Error(`filePath: ${docPath}`);
    const abs = join(TEMP_DATA_DIR, 'storage', ...docPath.split('/'));
    if (!existsSync(abs)) throw new Error(`файл не найден: ${abs}`);
  });

  await check('GET /students/:id/documents: ADMIN и COMMANDANT → 200', async () => {
    for (const token of [adminToken, cmdToken]) {
      const res = await api('GET', `/students/${studentB}/documents`, { token });
      expectStatus(res, 200);
      if (res.body?.data?.length !== 1) throw new Error(`найдено ${res.body?.data?.length}`);
      if (res.body.data[0].sizeBytes !== '12') throw new Error(`sizeBytes: ${res.body.data[0].sizeBytes}`);
    }
  });

  await check('COMMANDANT: DELETE документа → 403, документ остался', async () => {
    const res = await api('DELETE', `/students/${studentB}/documents/${docId}`, { token: cmdToken });
    expectStatus(res, 403);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "StudentDocument" WHERE id='${docId}';`);
    if (n !== '1') throw new Error('документ удалён');
  });

  await check('ADMIN: DELETE документа → 200, запись и файл удалены', async () => {
    const res = await api('DELETE', `/students/${studentB}/documents/${docId}`, { token: adminToken });
    expectStatus(res, 200);
    const n = scalar(TEMP_DB, `SELECT count(*) FROM "StudentDocument" WHERE id='${docId}';`);
    if (n !== '0') throw new Error('запись осталась');
    const abs = join(TEMP_DATA_DIR, 'storage', ...docPath.split('/'));
    if (existsSync(abs)) throw new Error('файл остался');
    const list = await api('GET', `/students/${studentB}/documents`, { token: adminToken });
    if (list.body?.data?.length !== 0) throw new Error('список не пуст');
  });

  await check('DELETE неизвестного документа → 404', async () => {
    const res = await api('DELETE', `/students/${studentB}/documents/00000000-0000-4000-8000-00000000ffff`, {
      token: adminToken,
    });
    expectStatus(res, 404);
  });

  console.log('== 13. AuditLog ==');
  await check('audit: STUDENT_CREATE ≥ 2, STUDENT_UPDATE ≥ 1', async () => {
    const create = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_CREATE';`);
    const update = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_UPDATE';`);
    if (Number(create) < 2) throw new Error(`create=${create}`);
    if (Number(update) < 1) throw new Error(`update=${update}`);
  });

  await check('audit: STUDENT_ARCHIVE = 1, STUDENT_RESTORE = 1', async () => {
    const arch = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_ARCHIVE';`);
    const rest = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_RESTORE';`);
    if (arch !== '1') throw new Error(`archive=${arch}`);
    if (rest !== '1') throw new Error(`restore=${rest}`);
  });

  await check('audit: DOCUMENT_UPLOAD = 1, DOCUMENT_DELETE = 1', async () => {
    const up = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_DOCUMENT_UPLOAD';`);
    const del = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE action='STUDENT_DOCUMENT_DELETE';`);
    if (up !== '1') throw new Error(`upload=${up}`);
    if (del !== '1') throw new Error(`delete=${del}`);
  });

  await check('audit: пароли не попадают в newValues', async () => {
    const leak = scalar(TEMP_DB, `SELECT count(*) FROM "AuditLog" WHERE "newValues"::text ~ 'AdminPass|CmdPass';`);
    if (leak !== '0') throw new Error(`утечка паролей: ${leak}`);
  });
}

// ---------- уборка ----------

console.log('== 14. Уборка ==');
killBackend();
await new Promise((r) => setTimeout(r, 500));
psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`);
mustOk('DROP временной БД', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
try {
  rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  record('временный каталог документов удалён', true);
} catch (e) {
  record('временный каталог документов удалён', false, String(e));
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
console.log('КП-3: управление студентами, права, архив и документы работают.');
