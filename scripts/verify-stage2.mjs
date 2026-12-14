/**
 * КП-2 (DEVELOPMENT_PLAN §Э2): проверка схемы на чистой БД.
 *   1. Создаёт временную БД dormitory_stage2_verify;
 *   2. prisma migrate deploy (дважды — идемпотентность) + сид ролей;
 *   3. Структурные проверки: таблицы, enum, частичные UNIQUE, EXCLUDE,
 *      составные FK, триггеры, btree_gist;
 *   4. Негативные сценарии: двойное ACTIVE-заселение, пересечения
 *      периодов, дубли AUTO-начисления и дефолтного тарифа, превышение
 *      сумм распределений/вместимости, составные FK, CHECK;
 *   5. Удаляет временную БД.
 * Запуск: npm run verify:stage2
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const TEMP_DB = 'dormitory_stage2_verify';

// ---------- окружение ----------

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
const secretsFile = join(dataDir, 'secrets.env');
if (!existsSync(secretsFile)) {
  console.error(`Нет ${secretsFile} — выполните npm run db:setup`);
  process.exit(1);
}
const databaseUrl = /^DATABASE_URL=(.+)$/m.exec(readFileSync(secretsFile, 'utf8'))?.[1]?.trim();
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

// ---------- отчёт ----------

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

/** Проверка, которая должна завершиться успехом; возвращает stdout. */
function mustOk(name, fn) {
  const r = fn();
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  record(name, r.status === 0, r.status === 0 ? '' : out.slice(0, 300));
  return out;
}

/** Проверка, которая должна упасть (и при желании — на конкретный текст). */
function mustFail(name, fn, match) {
  const r = fn();
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const failed = r.status !== 0;
  const matched = !match || match.test(out);
  record(name, failed && matched, failed ? (matched ? '' : `ошибка без ожидаемого текста: ${out.slice(0, 300)}`) : `не упала: ${out.slice(0, 200)}`);
}

function scalar(db, sql) {
  const r = psqlRun(db, sql);
  if (r.status !== 0) throw new Error(`scalar-запрос упал: ${r.stderr}`);
  return r.stdout.trim();
}

// ---------- id фиксированных сущностей ----------

const U = {
  user: '00000000-0000-4000-8000-000000000001',
  studA: '00000000-0000-4000-8000-000000000002',
  studB: '00000000-0000-4000-8000-000000000003',
  dorm: '00000000-0000-4000-8000-000000000010',
  bld: '00000000-0000-4000-8000-000000000011',
  flr: '00000000-0000-4000-8000-000000000012',
  room1: '00000000-0000-4000-8000-000000000013', // capacity 1
  room2: '00000000-0000-4000-8000-000000000014', // capacity 4
  period: '00000000-0000-4000-8000-000000000020',
  tG1: '00000000-0000-4000-8000-000000000030',
  tIndA: '00000000-0000-4000-8000-000000000031',
  tIndB: '00000000-0000-4000-8000-000000000032',
  accA: '00000000-0000-4000-8000-000000000040',
  chargeA: '00000000-0000-4000-8000-000000000050',
  payA: '00000000-0000-4000-8000-000000000060',
};

// ---------- шаги ----------

console.log('== 1. Временная БД ==');
mustOk('DROP старой временной БД', () =>
  psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`),
);
mustOk('DROP DATABASE IF EXISTS', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));
mustOk('CREATE DATABASE', () => psqlRun('postgres', `CREATE DATABASE ${TEMP_DB};`));

const tempUrl = databaseUrl.replace(/\/(\w+)(\?|$)/, `/${TEMP_DB}$2`);

console.log('== 2. migrate deploy на чистой БД ==');
const deploy1 = run(process.execPath, [prismaCli(), 'migrate', 'deploy'], { DATABASE_URL: tempUrl });
record('migrate deploy (1-й запуск)', deploy1.status === 0, deploy1.status === 0 ? '' : `${deploy1.stdout}${deploy1.stderr}`.slice(0, 400));
const deploy2 = run(process.execPath, [prismaCli(), 'migrate', 'deploy'], { DATABASE_URL: tempUrl });
record('migrate deploy (идемпотентность, 2-й запуск)', deploy2.status === 0, deploy2.status === 0 ? '' : `${deploy2.stdout}${deploy2.stderr}`.slice(0, 400));

console.log('== 3. Сид ролей ==');
const seed = run(process.execPath, [prismaCli(), 'db', 'seed'], { DATABASE_URL: tempUrl });
record('prisma db seed (Role ADMIN/COMMANDANT)', seed.status === 0, seed.status === 0 ? '' : `${seed.stdout}${seed.stderr}`.slice(0, 400));

console.log('== 4. Структурные проверки ==');
mustOk('таблиц: 19 (public 13 + finance 6, без _prisma_migrations)', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public','finance') AND table_type='BASE TABLE' AND table_name<>'_prisma_migrations';`);
  return { status: n === '19' ? 0 : 1, stdout: n, stderr: n === '19' ? '' : `получено ${n}` };
});
mustOk('enum-типов: 16', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE t.typtype='e' AND n.nspname IN ('public','finance');`);
  return { status: n === '16' ? 0 : 1, stdout: n, stderr: n === '16' ? '' : `получено ${n}` };
});
mustOk('расширение btree_gist', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_extension WHERE extname='btree_gist';`);
  return { status: n === '1' ? 0 : 1, stdout: n, stderr: n === '1' ? '' : `получено ${n}` };
});
mustOk('частичных UNIQUE: 5', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_indexes WHERE schemaname IN ('public','finance') AND indexname IN ('uq_accommodation_student_when_active','ux_charges_active_auto','ux_room_photos_main','ux_tariffs_default','ux_allocations_active_payment_charge');`);
  return { status: n === '5' ? 0 : 1, stdout: n, stderr: n === '5' ? '' : `получено ${n}` };
});
mustOk('EXCLUDE-ограничений: 3', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_constraint WHERE contype='x' AND connamespace IN ('public'::regnamespace,'finance'::regnamespace);`);
  return { status: n === '3' ? 0 : 1, stdout: n, stderr: n === '3' ? '' : `получено ${n}` };
});
mustOk('constraint-триггеров: 5', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN ('trg_allocation_limits','trg_payment_state_limit','trg_charge_amount_limit','trg_adjustment_charge_limit','trg_room_capacity');`);
  return { status: n === '5' ? 0 : 1, stdout: n, stderr: n === '5' ? '' : `получено ${n}` };
});
mustOk('составных FK: 4', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM pg_constraint WHERE contype='f' AND conname IN ('PaymentAllocation_paymentId_studentId_fkey','PaymentAllocation_chargeId_studentId_fkey','FinancialAdjustment_chargeId_studentId_fkey','FinancialAdjustment_paymentId_studentId_fkey');`);
  return { status: n === '4' ? 0 : 1, stdout: n, stderr: n === '4' ? '' : `получено ${n}` };
});
mustOk('сид: ровно 2 роли', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM "Role";`);
  return { status: n === '2' ? 0 : 1, stdout: n, stderr: n === '2' ? '' : `получено ${n}` };
});
mustOk('миграции: 3 applied, без ошибок', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)||'/'||count(*) FROM _prisma_migrations;`);
  return { status: n === '3/3' ? 0 : 1, stdout: n, stderr: n === '3/3' ? '' : `получено ${n}` };
});

console.log('== 5. Базовые данные ==');
// Кириллицу в SQL не используем: psql на Windows отдаёт аргументы в cp1251,
// а сервер ожидает UTF-8 (Prisma-сид идёт по TCP и не страдает).
const baseSql = `
INSERT INTO "Role" (code, name) VALUES ('ADMIN','Administrator') ON CONFLICT (code) DO NOTHING;
INSERT INTO "Role" (code, name) VALUES ('COMMANDANT','Commandant') ON CONFLICT (code) DO NOTHING;
INSERT INTO "User" (id, username, "passwordHash", "roleId", "updatedAt")
  SELECT '${U.user}', 'verify_admin', 'not-a-real-hash', id, now() FROM "Role" WHERE code='ADMIN'
  ON CONFLICT DO NOTHING;
INSERT INTO "Student" (id, "lastName", "firstName", "updatedAt") VALUES
  ('${U.studA}','Ivanov','Ivan', now()),
  ('${U.studB}','Petrov','Petr', now())
  ON CONFLICT DO NOTHING;
INSERT INTO "Dormitory" (id, name, "updatedAt") VALUES ('${U.dorm}','Verify Dorm', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Building" (id, "dormitoryId", name, "updatedAt") VALUES ('${U.bld}','${U.dorm}','Building 1', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Floor" (id, "buildingId", "floorNumber") VALUES ('${U.flr}','${U.bld}',1) ON CONFLICT DO NOTHING;
INSERT INTO "Room" (id, "floorId", "number", capacity, "updatedAt") VALUES
  ('${U.room1}','${U.flr}','101',1, now()),
  ('${U.room2}','${U.flr}','102',4, now())
  ON CONFLICT DO NOTHING;
INSERT INTO "finance"."FinancePeriod" (id, year, month) VALUES ('${U.period}', 2026, 12) ON CONFLICT DO NOTHING;
INSERT INTO "finance"."Tariff" (id, name, amount, "validFrom", "validTo", "studentId", "isDefault", "updatedAt") VALUES
  ('${U.tG1}','Base tariff 2026',3000,'2026-01-01','2026-12-31',NULL,true, now()),
  ('${U.tIndA}','Individual Ivanov',3500,'2026-01-01','2026-06-30','${U.studA}',false, now()),
  ('${U.tIndB}','Individual Petrov',3600,'2026-03-01','2026-09-30','${U.studB}',false, now())
  ON CONFLICT DO NOTHING;
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "updatedAt")
  VALUES ('${U.accA}','${U.studA}','${U.room1}','2026-01-01','ACTIVE','${U.user}', now())
  ON CONFLICT DO NOTHING;
INSERT INTO "finance"."Charge" (id, "accommodationId", "studentId", "financePeriodId", type, status, amount,
  "tariffId", "tariffNameSnapshot", "tariffAmountSnapshot", "periodStart", "periodEnd", "updatedAt")
  VALUES ('${U.chargeA}','${U.accA}','${U.studA}','${U.period}','AUTO','ACTIVE',3000,
  '${U.tG1}','Base tariff 2026',3000,'2026-12-01','2026-12-31', now())
  ON CONFLICT DO NOTHING;
INSERT INTO "finance"."Payment" (id, "studentId", "financePeriodId", amount, "paymentDate", method, status, "createdBy", "updatedAt")
  VALUES ('${U.payA}','${U.studA}','${U.period}',2000,'2026-12-10','CASH','POSTED','${U.user}', now())
  ON CONFLICT DO NOTHING;
`;
mustOk('базовые данные (иерархия, студенты, тарифы, заселение, начисление, платёж)', () => psqlRun(TEMP_DB, baseSql));

mustOk('позитив: индивидуальные тарифы разных студентов действуют одновременно', () => {
  const n = scalar(TEMP_DB, `SELECT count(*) FROM "finance"."Tariff" WHERE status='ACTIVE' AND "studentId" IS NOT NULL;`);
  return { status: n === '2' ? 0 : 1, stdout: n, stderr: n === '2' ? '' : `получено ${n}` };
});

console.log('== 6. Негативные сценарии ==');

mustFail(
  'два ACTIVE-заселения одного студента (EXCLUDE или uq)',
  () => psqlRun(TEMP_DB, `INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000071','${U.studA}','${U.room2}','2026-02-01','ACTIVE','${U.user}', now());`),
  /uq_accommodation_student_when_active|excl_accommodation_overlap/,
);

mustFail(
  'два НЕпересекающихся ACTIVE-заселения одного студента (только uq ловит)',
  () => psqlRun(TEMP_DB, `
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", "checkOutDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000089','${U.studB}','${U.room2}','2026-03-01','2026-04-01','ACTIVE','${U.user}', now());
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", "checkOutDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000090','${U.studB}','${U.room2}','2026-05-01','2026-06-01','ACTIVE','${U.user}', now());`),
  /uq_accommodation_student_when_active/,
);

mustFail(
  'пересечение периодов проживания одного студента (EXCLUDE)',
  () => psqlRun(TEMP_DB, `
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", "checkOutDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000072','${U.studB}','${U.room2}','2026-06-01','2026-06-30','COMPLETED','${U.user}', now());
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000073','${U.studB}','${U.room2}','2026-06-15','ACTIVE','${U.user}', now());`),
  /excl_accommodation_overlap/,
);

mustFail(
  'пересечение периодов двух ГЛОБАЛЬНЫХ тарифов',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."Tariff" (id, name, amount, "validFrom", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000074','Overlapping global',2500,'2026-06-01', now());`),
  /excl_tariff_global_overlap/,
);

mustFail(
  'пересечение периодов ИНДИВИДУАЛЬНЫХ тарифов одного студента',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."Tariff" (id, name, amount, "validFrom", "validTo", "studentId", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000075','Duplicate individual',3700,'2026-05-01','2026-07-01','${U.studA}', now());`),
  /excl_tariff_student_overlap/,
);

mustFail(
  'дубль AUTO-начисления за проживание и период',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."Charge" (id, "accommodationId", "studentId", "financePeriodId", type, status, amount, "tariffNameSnapshot", "tariffAmountSnapshot", "periodStart", "periodEnd", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000076','${U.accA}','${U.studA}','${U.period}','AUTO','ACTIVE',1000,'snapshot',1000,'2026-12-01','2026-12-31', now());`),
  /ux_charges_active_auto/,
);

mustFail(
  'второй активный тариф по умолчанию',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."Tariff" (id, name, amount, "validFrom", "isDefault", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000077','Second default',2000,'2027-01-01',true, now());`),
  /ux_tariffs_default/,
);

mustFail(
  'распределение сверх суммы платежа (отложенный триггер)',
  () => psqlRun(TEMP_DB, `
BEGIN;
INSERT INTO "finance"."PaymentAllocation" (id, "paymentId", "chargeId", "studentId", amount, "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000078','${U.payA}','${U.chargeA}','${U.studA}',2500, now());
COMMIT;`),
  /ALLOCATIONS_EXCEED_PAYMENT_AVAILABLE/,
);

mustFail(
  'распределение чужого студента (составной FK)',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."PaymentAllocation" (id, "paymentId", "chargeId", "studentId", amount, "updatedAt") VALUES ('00000000-0000-4000-8000-000000000079','${U.payA}','${U.chargeA}','${U.studB}',500, now());`),
  /PaymentAllocation_paymentId_studentId_fkey/,
);

mustOk(
  'позитив: первая активная аллокация проходит (deferred COMMIT)',
  () => psqlRun(TEMP_DB, `
BEGIN;
INSERT INTO "finance"."PaymentAllocation" (id, "paymentId", "chargeId", "studentId", amount, "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000080','${U.payA}','${U.chargeA}','${U.studA}',500, now());
COMMIT;`),
);

mustFail(
  'дубль активной аллокации пара платёж/начисление',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."PaymentAllocation" (id, "paymentId", "chargeId", "studentId", amount, "updatedAt") VALUES ('00000000-0000-4000-8000-000000000081','${U.payA}','${U.chargeA}','${U.studA}',300, now());`),
  /ux_allocations_active_payment_charge/,
);

mustOk(
  'позитив: после отмены старого распределения можно создать новое',
  () => psqlRun(TEMP_DB, `
BEGIN;
UPDATE "finance"."PaymentAllocation" SET status='CANCELLED', "updatedAt"=now()
  WHERE id='00000000-0000-4000-8000-000000000080';
INSERT INTO "finance"."PaymentAllocation" (id, "paymentId", "chargeId", "studentId", amount, "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000082','${U.payA}','${U.chargeA}','${U.studA}',400, now());
COMMIT;`),
);

mustFail(
  'превышение вместимости комнаты (отложенный триггер)',
  () => psqlRun(TEMP_DB, `
BEGIN;
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000083','${U.studB}','${U.room1}','2026-03-01','ACTIVE','${U.user}', now());
COMMIT;`),
  /ROOM_CAPACITY_EXCEEDED/,
);

mustFail(
  'дубль финансового периода (год, месяц)',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."FinancePeriod" (id, year, month) VALUES ('00000000-0000-4000-8000-000000000084', 2026, 12);`),
  /FinancePeriod_year_month_key/,
);

mustFail(
  'CHARGE_CORRECTION без ссылки на начисление (chk_fa_refs)',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."FinancialAdjustment" (id, type, "studentId", "financePeriodId", amount, reason, "adjustmentDate", "createdBy", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000085','CHARGE_CORRECTION','${U.studA}','${U.period}',100,'reason','2026-12-14','${U.user}', now());`),
  /chk_fa_refs/,
);

mustFail(
  'отрицательная сумма корректировки (знак задаётся типом)',
  () => psqlRun(TEMP_DB, `INSERT INTO "finance"."FinancialAdjustment" (id, type, "studentId", "financePeriodId", "paymentId", amount, reason, "adjustmentDate", "createdBy", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000086','REFUND','${U.studA}','${U.period}','${U.payA}',-50,'reason','2026-12-14','${U.user}', now());`),
  /chk_fa_amount_positive/,
);

mustFail(
  'REVERSED-платёж с действующими распределениями',
  () => psqlRun(TEMP_DB, `
BEGIN;
UPDATE "finance"."Payment" SET status='REVERSED', "updatedAt"=now() WHERE id='${U.payA}';
COMMIT;`),
  /ACTIVE_ALLOCATIONS_ON_REVERSED_PAYMENT/,
);

mustFail(
  'выселение раньше заселения (ck_accommodation_dates_order)',
  () => psqlRun(TEMP_DB, `INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", "checkOutDate", status, "createdBy", "updatedAt") VALUES ('00000000-0000-4000-8000-000000000087','${U.studB}','${U.room2}','2026-09-01','2026-08-01','COMPLETED','${U.user}', now());`),
  /ck_accommodation_dates_order/,
);

mustFail(
  'недопустимый код роли (ck_role_code_values)',
  () => psqlRun(TEMP_DB, `INSERT INTO "Role" (code, name) VALUES ('MANAGER','Manager');`),
  /ck_role_code_values/,
);

mustOk(
  'позитив: новое заселение после завершённого (без пересечения) разрешено',
  () => psqlRun(TEMP_DB, `
BEGIN;
INSERT INTO "Accommodation" (id, "studentId", "roomId", "checkInDate", status, "createdBy", "updatedAt")
  VALUES ('00000000-0000-4000-8000-000000000088','${U.studB}','${U.room2}','2026-08-01','ACTIVE','${U.user}', now());
COMMIT;`),
);

// ---------- уборка ----------

console.log('== 7. Уборка ==');
psqlRun('postgres', `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='${TEMP_DB}' AND pid<>pg_backend_pid();`);
mustOk('DROP временной БД', () => psqlRun('postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE);`));

// ---------- итог ----------

const failed = results.filter((r) => !r.ok);
console.log(`\nИтог: ${results.length - failed.length}/${results.length} проверок пройдено.`);
if (failed.length > 0) {
  console.log('Провалены:');
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `: ${f.detail}` : ''}`);
  process.exit(1);
}
console.log('КП-2: схема воспроизводима на чистой БД, ограничения работают.');
