/**
 * CLI автонастройки PostgreSQL (Э10, R-D-75): общий код с окном-мастером
 * (`electron/first-run/core.ts` — без дублирования). Создаёт роль/БД из
 * secrets.env, запускает `prisma migrate deploy` и сид.
 *
 * Пароль суперпользователя передаётся только через окружение
 * (DORMITORY_PG_SUPER_PASSWORD) — не в argv (R-D-71).
 * Запуск: DORMITORY_PG_SUPER_PASSWORD=... npx tsx scripts/first-run/init-db.ts
 */
import { join } from 'node:path';
import { configureDatabase } from '../../electron/first-run/core';

// scripts/first-run/init-db.ts → корень репозитория (запуск через tsx, CJS)
const root = join(__dirname, '..', '..');

const superPassword = process.env.DORMITORY_PG_SUPER_PASSWORD;
if (!superPassword) {
  console.error('Не задана переменная окружения DORMITORY_PG_SUPER_PASSWORD (пароль в env, не в argv).');
  process.exit(1);
}

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(process.env.HOME ?? '', 'AppData', 'Local'), 'DormitoryManagement');

const result = configureDatabase({
  appPath: root,
  secretsFile: join(dataDir, 'secrets.env'),
  superuser: process.env.DORMITORY_PG_SUPERUSER || 'postgres',
  superPassword,
});

if (result.step === 'ready') {
  console.log('OK: роль/БД настроены, миграции и сид применены.');
  process.exit(0);
}
console.error(`FAIL [${result.step}] ${result.detail ?? 'неизвестная ошибка'}`);
process.exit(1);
