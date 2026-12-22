/**
 * Этап 10 (DEVELOPMENT_PLAN §Э10, ТЗ §19):
 *   1. Состав установщика: NSIS-файл и win-unpacked (Prisma CLI, миграции,
 *      сид, resources/INSTALLATION.txt, first-run-preload);
 *   2. Тихая установка /S во временный каталог (+ ярлык рабочего стола);
 *   3. Автонастройка PostgreSQL (R-D-75) — CLI scripts/first-run/init-db.ts
 *      на ВРЕМЕННОЙ роли/БД (dev-роль/БД dormitory не затрагиваются);
 *   4. Первый запуск установленного приложения (DORMITORY_NO_WINDOW): health;
 *   5. Перезапуск: health (идемпотентность инициализации);
 *   6. Обновление: повторная тихая установка поверх → health, данные целы;
 *   7. Отказ (R-D-14): свежий каталог данных + недоступная БД → headless-
 *      завершение с сообщением [first-run], без зависания и crash-loop;
 *   8. Офлайн: во frontend/electron нет внешних сетевых вызовов;
 *   9. Тихое удаление: приложение и ярлык удалены, каталог данных сохранён;
 *  10. Очистка: временная БД/роль удаляются, temp-каталоги убираются.
 * Запуск: npm run verify:stage10
 * Пароль суперпользователя PostgreSQL (для п.3 и очистки): env
 * DORMITORY_PG_SUPER_PASSWORD либо интерактивный скрытый ввод (R-D-71:
 * не отображается и не журналируется). Без него п.3 фиксирует FAIL,
 * остальные сценарии идут на временной БД, создаваемой dev-ролью.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const SETUP = join(root, 'release', `DormitoryManagement Setup ${pkg.version}.exe`);
const INSTALL_DIR = join(tmpdir(), 'dormitory_stage10_install');
const INSTALL_EXE = join(INSTALL_DIR, 'DormitoryManagement.exe');
const DATA_DIR = join(tmpdir(), 'dormitory_stage10_data');
const FRESH_DIR = join(tmpdir(), 'dormitory_stage10_fresh');
const APP_LOG = join(tmpdir(), 'dormitory_stage10_app.log');
const TEMP_DB = 'dormitory_stage10';
const TEMP_ROLE = 'dormitory_stage10';

const realDataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');

// ---------- окружение dev-БД (только host/port/роль для запросов) ----------

const devSecretsFile = join(realDataDir, 'secrets.env');
if (!existsSync(devSecretsFile)) {
  console.error(`Нет ${devSecretsFile} — выполните npm run db:setup`);
  process.exit(1);
}
const devSecrets = {};
for (const line of readFileSync(devSecretsFile, 'utf8').split(/\r?\n/)) {
  const t = line.trim();
  if (!t || t.startsWith('#') || !t.includes('=')) continue;
  const eq = t.indexOf('=');
  devSecrets[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
}
const devUrlMatch = (devSecrets.DATABASE_URL || '').match(
  /^postgresql:\/\/([^:]+):([^@]+)@([^:/]+):(\d+)\/(\w+)/,
);
if (!devUrlMatch) {
  console.error('Не удалось разобрать DATABASE_URL из dev secrets.env');
  process.exit(1);
}
const [, devRole, devPassRaw, pgHost, pgPort] = devUrlMatch;
const devPass = decodeURIComponent(devPassRaw);

function findPsql() {
  if (process.env.PSQL_PATH) return process.env.PSQL_PATH;
  const bases = ['C:\\Program Files\\PostgreSQL', 'C:\\Program Files (x86)\\PostgreSQL'];
  for (const base of bases) {
    if (!existsSync(base)) continue;
    try {
      const versions = readdirSync(base).sort().reverse();
      for (const v of versions) {
        const candidate = join(base, v, 'bin', 'psql.exe');
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      /* нет доступа */
    }
  }
  throw new Error('psql не найден (укажите PSQL_PATH).');
}
const psql = findPsql();

function packageBin(name) {
  const pkgPath = join(root, 'node_modules', name, 'package.json');
  if (!existsSync(pkgPath)) throw new Error(`Не найден пакет ${name} — npm install`);
  const p = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const bin = typeof p.bin === 'string' ? p.bin : p.bin[Object.keys(p.bin)[0]];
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

function psqlAs(user, password, db, sql) {
  return run(
    psql,
    ['-U', user, '-h', pgHost, '-p', pgPort, '-d', db, '-v', 'ON_ERROR_STOP=1', '-w', '-t', '-A', '-c', sql],
    { PGPASSWORD: password },
  );
}

// ---------- отчёт ----------

const results = [];
function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}
function info(text) {
  console.log(`INFO  ${text}`);
}
function skip(name, reason) {
  results.push({ name, ok: false, detail: `пропущено: ${reason}` });
  console.log(`SKIP  ${name} — ${reason}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function tailLog(lines = 15) {
  try {
    return readFileSync(APP_LOG, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-lines)
      .join(' | ')
      .slice(0, 500);
  } catch {
    return '';
  }
}

// ---------- суперпользователь (пароль не в argv и не в журнале, R-D-71) ----------

function askHidden(prompt) {
  return new Promise((resolve) => {
    const input = process.stdin;
    const output = process.stdout;
    output.write(prompt);
    input.setRawMode(true);
    input.resume();
    let buf = '';
    const onData = (chunk) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          output.write('\n');
          resolve(buf);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    function cleanup() {
      input.removeListener('data', onData);
      try {
        input.setRawMode(false);
      } catch {
        /* не TTY */
      }
      input.pause();
    }
    input.on('data', onData);
  });
}

async function resolveSuperuser() {
  const user = process.env.DORMITORY_PG_SUPERUSER || 'postgres';
  if (process.env.DORMITORY_PG_SUPER_PASSWORD) return { user, password: process.env.DORMITORY_PG_SUPER_PASSWORD };
  if (process.stdin.isTTY) {
    const password = await askHidden(`Пароль суперпользователя PostgreSQL (${user}, скрытый ввод): `);
    if (password) return { user, password };
  }
  return null;
}

// ---------- запуск установленного приложения ----------

async function isPortBusy(port) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const done = (busy) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(600, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function detectPort() {
  for (const dir of ['dormitory-management', 'DormitoryManagement']) {
    const file = join(process.env.APPDATA || '', dir, 'settings.json');
    if (!existsSync(file)) continue;
    try {
      const s = JSON.parse(readFileSync(file, 'utf8'));
      if (Number.isInteger(s.backendPort) && s.backendPort > 0) return s.backendPort;
      const u = new URL(String(s.backendUrl || ''));
      if (u.port) return Number(u.port);
    } catch {
      /* повреждённый settings.json — порт по умолчанию */
    }
  }
  return 3200;
}

const port = detectPort();
const HEALTH = `http://127.0.0.1:${port}/api/v1/health`;

function launchInstalled(dataDir) {
  const fd = openSync(APP_LOG, 'w');
  const child = spawn(INSTALL_EXE, [], {
    env: { ...process.env, DORMITORY_NO_WINDOW: '1', DORMITORY_DATA_DIR: dataDir },
    stdio: ['ignore', fd, fd],
    windowsHide: true,
  });
  return { child, fd };
}

function stopApp(handle) {
  if (handle.child.pid && handle.child.exitCode === null) {
    spawnSync('taskkill', ['/pid', String(handle.child.pid), '/T', '/F'], { stdio: 'ignore' });
  }
  try {
    closeSync(handle.fd);
  } catch {
    /* уже закрыт */
  }
  // PID-файл мог остаться после принудительного завершения — убираем,
  // чтобы следующий запуск не принял его за живой процесс
  rmSync(join(DATA_DIR, 'backend.pid'), { force: true });
  rmSync(join(FRESH_DIR, 'backend.pid'), { force: true });
}

async function waitHealth(handle, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    if (handle.child.exitCode !== null) {
      return { ok: false, detail: `приложение завершилось (код ${handle.child.exitCode}); ${tailLog()}` };
    }
    try {
      const res = await fetch(HEALTH, { signal: AbortSignal.timeout(2000) });
      const body = await res.json();
      const d = body?.data;
      if (d?.status === 'ok' && d?.db === 'up') {
        return { ok: true, detail: `health ok (версия ${d.version ?? '?'})` };
      }
      last = `status=${d?.status} db=${d?.db}`;
    } catch (e) {
      last = e.message;
    }
    await sleep(1500);
  }
  return { ok: false, detail: `health не поднялся за ${Math.round(timeoutMs / 1000)} с (${last}); ${tailLog()}` };
}

async function scenarioLaunch(name, dataDir) {
  if (!existsSync(INSTALL_EXE)) {
    skip(name, 'приложение не установлено');
    return false;
  }
  const handle = launchInstalled(dataDir);
  const health = await waitHealth(handle, 120_000);
  const alive = handle.child.exitCode === null;
  stopApp(handle);
  record(name, health.ok && alive, health.ok ? health.detail : health.detail);
  await sleep(1500);
  return health.ok;
}

// ---------- сценарии ----------

function scenarioInstaller() {
  record('Установщик собран (release/*Setup*.exe)', existsSync(SETUP), SETUP);
}

function scenarioQuietInstall() {
  rmForce(INSTALL_DIR);
  const r = run(SETUP, ['/S', `/D=${INSTALL_DIR}`], {}, { timeout: 300_000, cwd: undefined });
  const exeReady = existsSync(INSTALL_EXE);
  record(
    'Тихая установка /S во временный каталог',
    r.status === 0 && exeReady,
    r.status === 0 ? '' : `код ${r.status}: ${(r.stderr || r.stdout || '').slice(0, 200)}`,
  );
  if (!exeReady) return;

  const appDir = join(INSTALL_DIR, 'resources', 'app');
  const required = [
    'DormitoryManagement.exe',
    join('resources', 'app', 'prisma', 'schema.prisma'),
    join('resources', 'app', 'prisma', 'seed.mjs'),
    join('resources', 'app', 'prisma', 'migrations'),
    join('resources', 'app', 'resources', 'INSTALLATION.txt'),
    join('resources', 'app', 'dist-electron', 'main.js'),
    join('resources', 'app', 'dist-electron', 'first-run-preload.js'),
    join('resources', 'app', 'dist', 'backend', 'main.js'),
    join('resources', 'app', 'dist', 'frontend', 'index.html'),
    join('resources', 'app', 'node_modules', 'prisma', 'build', 'index.js'),
  ];
  const missing = required.filter((rel) => !existsSync(join(INSTALL_DIR, rel)));
  const migrations = existsSync(join(appDir, 'prisma', 'migrations'))
    ? readdirSync(join(appDir, 'prisma', 'migrations')).length
    : 0;
  record(
    'Состав установленного приложения (prisma/миграции/сид/инструкция/preload)',
    missing.length === 0 && migrations > 0,
    missing.length ? `нет: ${missing.join(', ')}` : `миграций: ${migrations}`,
  );
}

function findDesktopShortcut() {
  const dirs = [join(process.env.USERPROFILE || '', 'Desktop'), join(process.env.PUBLIC || '', 'Desktop')];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const hit = readdirSync(dir).find((n) => /^dormitory.*\.lnk$/i.test(n));
    if (hit) return join(dir, hit);
  }
  return null;
}

let shortcutBefore = null;

function scenarioShortcut() {
  shortcutBefore = findDesktopShortcut();
  info(`Ярлык рабочего стола: ${shortcutBefore ?? 'не найден (проверьте каталог рабочего стола вручную)'}`);
}

/** R-D-75: автонастройка роли/БД на временных имени/пароле (dev не трогаем). */
async function scenarioInitDb(superCreds) {
  rmForce(DATA_DIR);
  mkdirSync(DATA_DIR, { recursive: true });
  const rolePass = createHash('sha256').update(String(Date.now()) + Math.random()).digest('hex').slice(0, 24);
  // суперпользователь доступен → временная роль из DATABASE_URL (путь R-D-75);
  // иначе fallback: БД от имени dev-роли (CREATEDB), подключение — dev-ролью
  const dbUser = superCreds ? TEMP_ROLE : devRole;
  const dbPass = superCreds ? rolePass : devPass;
  const tempUrl = `postgresql://${dbUser}:${dbPass}@${pgHost}:${pgPort}/${TEMP_DB}?schema=public`;
  writeFileSync(
    join(DATA_DIR, 'secrets.env'),
    `DATABASE_URL=${tempUrl}\nJWT_SECRET=${createHash('sha256').update(String(Math.random())).digest('hex')}\n`,
    'utf8',
  );

  let dbReady = false;
  if (superCreds) {
    const r = run(process.execPath, [packageBin('tsx'), 'scripts/first-run/init-db.ts'], {
      DORMITORY_DATA_DIR: DATA_DIR,
      DORMITORY_PG_SUPERUSER: superCreds.user,
      DORMITORY_PG_SUPER_PASSWORD: superCreds.password,
    });
    const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
    record(
      'Автонастройка PostgreSQL через CLI (R-D-75: роль+БД+миграции+сид)',
      r.status === 0,
      r.status === 0 ? '' : out.slice(0, 300),
    );
    dbReady = r.status === 0;
  } else {
    const created = psqlAs(devRole, devPass, 'postgres', `CREATE DATABASE ${TEMP_DB} OWNER ${devRole}`);
    let detail = (created.stderr || created.stdout || '').trim().slice(0, 200);
    if (created.status === 0) {
      const mig = run(process.execPath, [packageBin('prisma'), 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], {
        DATABASE_URL: tempUrl,
      });
      const seed = run(process.execPath, ['prisma/seed.mjs'], { DATABASE_URL: tempUrl });
      dbReady = mig.status === 0 && seed.status === 0;
      if (!dbReady) {
        detail = `migrate=${mig.status} seed=${seed.status}: ${(mig.stderr || mig.stdout || seed.stderr || seed.stdout || '').trim().slice(0, 200)}`;
      }
    }
    record(
      'Автонастройка PostgreSQL через CLI (R-D-75: роль+БД+миграции+сид)',
      false,
      `нет пароля суперпользователя (env DORMITORY_PG_SUPER_PASSWORD или интерактивный запуск)` +
        (dbReady ? '; fallback: временная БД создана dev-ролью, сценарии продолжены' : `; fallback не удался: ${detail}`),
    );
  }

  if (!dbReady) return false;

  const tables = psqlAs(
    dbUser,
    dbPass,
    TEMP_DB,
    `SELECT count(*) FROM information_schema.tables WHERE table_schema IN ('public','finance') AND table_type='BASE TABLE' AND table_name<>'_prisma_migrations'`,
  );
  const roles = psqlAs(dbUser, dbPass, TEMP_DB, `SELECT count(*) FROM "Role"`);
  const failed = psqlAs(dbUser, dbPass, TEMP_DB, `SELECT count(*) FROM _prisma_migrations WHERE rolled_back_at IS NOT NULL`);
  const tableCount = Number((tables.stdout || '').trim());
  const roleCount = Number((roles.stdout || '').trim());
  record(
    'Временная БД: миграции применены, сид ролей выполнен',
    tables.status === 0 && roleCount === 2 && Number((failed.stdout || '0').trim()) === 0,
    `таблиц: ${tableCount || '?'}, ролей: ${roleCount || '?'} (ожидается 2), откатов: ${(failed.stdout || '?').trim()}`,
  );
  return true;
}

/** R-D-14: недоступная БД → headless-завершение с сообщением, без зависания. */
async function scenarioHeadlessFailure() {
  rmForce(FRESH_DIR);
  mkdirSync(FRESH_DIR, { recursive: true });
  const handle = launchInstalled(FRESH_DIR);
  const deadline = Date.now() + 60_000;
  while (handle.child.exitCode === null && Date.now() < deadline) {
    if ((await isPortBusy(port)) && handle.child.exitCode === null) {
      // Backend поднялся — сценарий «отказ» не сработал (ожидалось завершение)
      break;
    }
    await sleep(1000);
  }
  const exited = handle.child.exitCode !== null;
  const log = (() => {
    try {
      return readFileSync(APP_LOG, 'utf8');
    } catch {
      return '';
    }
  })();
  const hasMessage = log.includes('[first-run]');
  stopApp(handle);
  record(
    'Отказ инициализации: headless-завершение с сообщением [first-run] (R-D-14)',
    exited && hasMessage,
    exited ? (hasMessage ? '' : `нет сообщения [first-run]; ${tailLog(5)}`) : 'приложение не завершилось за 60 с',
  );
  rmForce(FRESH_DIR);
  await sleep(1500);
}

function scenarioUpdate() {
  if (!existsSync(INSTALL_EXE)) {
    skip('Обновление: повторная тихая установка поверх', 'приложение не установлено');
    return;
  }
  const before = sha256(join(DATA_DIR, 'secrets.env'));
  const r = run(SETUP, ['/S', `/D=${INSTALL_DIR}`], {}, { timeout: 300_000, cwd: undefined });
  const after = existsSync(join(DATA_DIR, 'secrets.env')) ? sha256(join(DATA_DIR, 'secrets.env')) : '';
  record(
    'Обновление: повторная тихая установка поверх, данные не потеряны',
    r.status === 0 && existsSync(INSTALL_EXE) && before === after,
    r.status === 0 ? '' : `код ${r.status}`,
  );
}

/** Офлайн (ТЗ §19): нет внешних сетевых вызовов во frontend/electron. */
function scenarioOffline() {
  const files = [];
  const collect = (dir, exts) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full, exts);
      else if (exts.some((e) => entry.name.endsWith(e)) && !entry.name.endsWith('.map')) files.push(full);
    }
  };
  collect(join(root, 'dist', 'frontend'), ['.js', '.css', '.html']);
  collect(join(root, 'dist-electron'), ['.js']);

  const patterns = [
    [/\bfetch\(\s*["'`]https?:\/\//i, 'fetch с абсолютным URL'],
    [/\.open\(\s*["'][A-Z]+["']\s*,\s*["']https?:\/\//i, 'XHR с абсолютным URL'],
    [/new\s+WebSocket\(\s*["'`]wss?:\/\//i, 'WebSocket на внешний адрес'],
    [/navigator\.sendBeacon\(\s*["']https?:\/\//i, 'sendBeacon'],
    [/\bimport\(\s*["']https?:\/\//i, 'динамический import'],
    [/(?:src|href)\s*=\s*["']https?:\/\/(?!127\.0\.0\.1|localhost)/i, 'внешняя ссылка в разметке'],
  ];
  const violations = [];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const [re, label] of patterns) {
      const m = re.exec(text);
      if (m) violations.push(`${file.slice(root.length + 1)}: ${label} (${m[0].slice(0, 60)})`);
      if (violations.length >= 5) break;
    }
    if (violations.length >= 5) break;
  }
  record(
    'Офлайн: нет внешних сетевых вызовов во frontend/electron',
    files.length > 0 && violations.length === 0,
    violations.length ? violations.join('; ') : `проверено файлов: ${files.length}`,
  );
}

async function scenarioUninstall() {
  if (!existsSync(INSTALL_DIR)) {
    skip('Тихое удаление', 'каталог установки отсутствует');
    return;
  }
  const uninstaller = readdirSync(INSTALL_DIR).find((n) => /^Uninstall.*\.exe$/i.test(n));
  if (!uninstaller) {
    record('Тихое удаление', false, 'uninstaller не найден в каталоге установки');
    return;
  }
  // NSIS на Windows может не дожать удаление с первого раза (кратковременные
  // блокировки файлов недавно запущенного приложения) — повторяем с паузами
  let leftovers = [];
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    if (!existsSync(join(INSTALL_DIR, uninstaller))) break; // уже полностью удалён
    const r = run(join(INSTALL_DIR, uninstaller), ['/S'], {}, { timeout: 180_000, cwd: undefined });
    if (r.status !== 0) {
      record('Тихое удаление: приложение удалено, каталог данных сохранён', false, `код uninstaller ${r.status}`);
      return;
    }
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && existsSync(INSTALL_EXE)) await sleep(500);
    // даём время сняться блокировкам и «доехать» отложенному удалению
    for (let w = 0; w < 10; w += 1) {
      leftovers = existsSync(INSTALL_DIR)
        ? readdirSync(INSTALL_DIR).filter((n) => n !== uninstaller)
        : [];
      if (leftovers.length === 0) break;
      await sleep(1000);
    }
    if (!existsSync(INSTALL_EXE) && leftovers.length === 0) break;
    await sleep(3000);
  }
  record(
    'Тихое удаление: приложение удалено, каталог данных сохранён',
    !existsSync(INSTALL_EXE) && leftovers.length === 0 && existsSync(DATA_DIR),
    leftovers.length ? `остались файлы: ${leftovers.slice(0, 5).join(', ')}` : '',
  );
  if (shortcutBefore) {
    record('Ярлык удалён вместе с приложением', !existsSync(shortcutBefore));
  }
}

function scenarioDataPreserved() {
  record(
    'Каталог данных пользователя (%LOCALAPPDATA%) не затронут',
    existsSync(join(realDataDir, 'secrets.env')),
    realDataDir,
  );
}

// ---------- очистка ----------

/** Удаление с повторами: Windows может кратковременно блокировать файлы. */
function rmForce(path) {
  for (let i = 0; i < 5; i += 1) {
    try {
      rmSync(path, { recursive: true, force: true });
      return true;
    } catch {
      /* блокировка — ждём и пробуем ещё раз */
    }
    // блокировки файлов после завершения процессов снимаются через секунды
    spawnSync('ping', ['-n', '3', '127.0.0.1'], { stdio: 'ignore' });
  }
  info(`Не удалось удалить ${path} (файлы заняты) — удалите вручную.`);
  return false;
}

async function cleanup(superCreds) {
  try {
    if (existsSync(INSTALL_EXE)) {
      spawnSync('taskkill', ['/IM', 'DormitoryManagement.exe', '/F'], { stdio: 'ignore' });
    }
    if (superCreds) {
      // DROP DATABASE нельзя выполнять в одной транзакции с другими
      // командами (psql -c объединяет их) — выполняем раздельно
      const dropDb = psqlAs(superCreds.user, superCreds.password, 'postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE)`);
      const dropRole = psqlAs(superCreds.user, superCreds.password, 'postgres', `DROP ROLE IF EXISTS ${TEMP_ROLE}`);
      const err = `${dropDb.stderr || ''}${dropRole.stderr || ''}`.trim();
      if (dropDb.status !== 0 || dropRole.status !== 0) {
        info(`Очистка временной БД/роли: ${err.slice(0, 200)}`);
      }
    } else {
      psqlAs(devRole, devPass, 'postgres', `DROP DATABASE IF EXISTS ${TEMP_DB} WITH (FORCE)`);
    }
  } finally {
    rmForce(INSTALL_DIR);
    rmForce(DATA_DIR);
    rmForce(FRESH_DIR);
    rmSync(APP_LOG, { force: true });
  }
}

// ---------- main ----------

async function main() {
  console.log(`verify:stage10 — установщик, первый запуск, обновление (порт ${port})`);

  if (!existsSync(SETUP)) {
    console.error(`Нет установщика ${SETUP} — выполните npm run dist`);
    process.exit(1);
  }

  // чужие экземпляры приложения мешают (одиночный экземпляр + общий порт)
  spawnSync('taskkill', ['/IM', 'DormitoryManagement.exe', '/F'], { stdio: 'ignore' });
  if (await isPortBusy(port)) {
    console.error(`Порт ${port} занят — закрите запущенное приложение (npm start / npm run dev) и повторите.`);
    process.exit(1);
  }

  const superCreds = await resolveSuperuser();
  if (!superCreds) {
    info('Пароль суперпользователя не задан — сценарий R-D-75 будет помечен FAIL (см. шапку скрипта).');
  }

  let dbReady = false;
  try {
    scenarioInstaller();
    scenarioQuietInstall();
    scenarioShortcut();
    dbReady = await scenarioInitDb(superCreds);

    if (dbReady) {
      await scenarioLaunch('Первый запуск установленного приложения (headless)', DATA_DIR);
      await scenarioLaunch('Перезапуск установленного приложения', DATA_DIR);
      scenarioUpdate();
      await scenarioLaunch('Запуск после обновления', DATA_DIR);
    } else {
      skip('Первый запуск установленного приложения (headless)', 'нет готовой БД');
      skip('Перезапуск установленного приложения', 'нет готовой БД');
      skip('Обновление: повторная тихая установка поверх', 'нет готовой БД');
    }

    await scenarioHeadlessFailure();
    scenarioOffline();
    await scenarioUninstall();
    scenarioDataPreserved();
  } finally {
    await cleanup(superCreds);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\nИтого: ${results.length - failed.length}/${results.length} проверок пройдено.`);
  console.log(
    'Ручная проверка (не автоматизируется headless): окно мастера первого запуска — ' +
      'варианты «Настроить автоматически» и «Я настрою сам» (resources/INSTALLATION.txt).',
  );
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
