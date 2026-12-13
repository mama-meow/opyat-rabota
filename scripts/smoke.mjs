/**
 * Smoke-тест Этапа 1 (DEVELOPMENT_PLAN §Э1): запуск собранного Backend,
 * проверка GET /api/v1/health (формат `{ data }`, db=up при работающей БД).
 *
 * Запуск: npm run smoke  (после npm run build:backend)
 * Обход проверки БД: SMOKE_ALLOW_DB_DOWN=1
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
const secretsFile = join(dataDir, 'secrets.env');

if (!existsSync('dist/backend/main.js')) {
  console.error('SMOKE FAIL: нет dist/backend/main.js — выполните npm run build:backend');
  process.exit(1);
}
if (!existsSync(secretsFile)) {
  console.error(`SMOKE FAIL: нет ${secretsFile} — выполните npm run secrets:init`);
  process.exit(1);
}

const secrets = {};
for (const line of readFileSync(secretsFile, 'utf8').split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
  const eq = trimmed.indexOf('=');
  secrets[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
}

const port = process.env.SMOKE_PORT || '3299';
const child = spawn(process.execPath, ['dist/backend/main.js'], {
  env: {
    ...process.env,
    ...secrets,
    PORT: port,
    HOST: '127.0.0.1',
    APP_VERSION: '0.1.0-smoke',
    DORMITORY_DATA_DIR: dataDir,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let stderrBuf = '';
child.stdout.on('data', (buf) => process.stdout.write(`[be] ${buf}`));
child.stderr.on('data', (buf) => {
  stderrBuf += buf.toString('utf8');
  process.stderr.write(`[be:err] ${buf}`);
});

function killChild() {
  if (child.exitCode === null && child.pid) {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
}

const deadline = Date.now() + 30_000;
let ok = false;
let lastError = '';

while (Date.now() < deadline && !ok) {
  if (child.exitCode !== null) {
    lastError = `Backend завершился (code=${child.exitCode})`;
    break;
  }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/health`, {
      signal: AbortSignal.timeout(2000),
    });
    const body = await res.json();
    const data = body?.data;
    if (data?.status === 'ok') {
      console.log(
        `health: status=${data.status} db=${data.db} version=${data.version} http=${res.status}`,
      );
      const expectedStatus = data.db === 'up' ? 200 : 503;
      if (res.status !== expectedStatus) {
        lastError = `неожиданный HTTP ${res.status} (ожидался ${expectedStatus})`;
        break;
      }
      if (data.db !== 'up' && process.env.SMOKE_ALLOW_DB_DOWN !== '1') {
        lastError = 'db=down (запустите PostgreSQL или задайте SMOKE_ALLOW_DB_DOWN=1)';
        break;
      }
      ok = true;
      break;
    }
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
  }
  await new Promise((r) => setTimeout(r, 500));
}

killChild();

if (ok) {
  console.log('SMOKE OK');
  process.exit(0);
}
console.error(`SMOKE FAIL: ${lastError}`);
if (stderrBuf) console.error(`stderr (последние 800 символов):\n${stderrBuf.slice(-800)}`);
process.exit(1);
