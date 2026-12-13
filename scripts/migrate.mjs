/**
 * Обёртка `prisma migrate dev/status`: берёт DATABASE_URL из secrets.env
 * каталога данных приложения (Q-SEC-01/R-D-17), т.к. файла .env в репозитории нет.
 * Запуск: npm run prisma:migrate -- [--name init_trial] [status ...]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const dataDir =
  process.env.DORMITORY_DATA_DIR ||
  join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
const secretsFile = join(dataDir, 'secrets.env');

if (!existsSync(secretsFile)) {
  console.error(`Нет ${secretsFile} — выполните npm run db:setup`);
  process.exit(1);
}

const content = readFileSync(secretsFile, 'utf8');
const databaseUrl = /^DATABASE_URL=(.+)$/m.exec(content)?.[1]?.trim();
if (!databaseUrl) {
  console.error(`В ${secretsFile} нет DATABASE_URL — выполните npm run db:setup`);
  process.exit(1);
}

const args = process.argv.slice(2);
let command = args[0] || 'dev';
let rest = args.slice(1);
if (command.startsWith('-')) {
  rest = args;
  command = 'dev';
}
if (command === 'dev' && !rest.includes('--name') && !rest.includes('--create-only')) {
  rest.push('--name', 'update');
}

const prismaPkg = join(root, 'node_modules', 'prisma', 'package.json');
if (!existsSync(prismaPkg)) {
  console.error('Не найден пакет prisma — выполните npm install');
  process.exit(1);
}
const pkg = JSON.parse(readFileSync(prismaPkg, 'utf8'));
const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.prisma;
if (!bin) {
  console.error('В пакете prisma не объявлен bin');
  process.exit(1);
}
const cli = join(dirname(prismaPkg), bin);

const result = spawnSync(process.execPath, [cli, 'migrate', command, ...rest], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, DATABASE_URL: databaseUrl },
});
process.exit(result.status ?? 1);
