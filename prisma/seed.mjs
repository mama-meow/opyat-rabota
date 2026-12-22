/**
 * Сид Этапа 2 (DEVELOPMENT_PLAN §Э2 п.4, Q-OPS-02): справочник ролей
 * ADMIN и COMMANDANT. Идемпотентен (upsert по code). Первый администратор
 * создаётся setup-wizard (R-D-37), не здесь.
 *
 * Единственный сид для dev и prod (Э10): plain Node без tsx — запускается
 * `node prisma/seed.mjs` (npm run db:seed, `prisma db seed`, первый запуск
 * установленного приложения). DATABASE_URL — из окружения либо из secrets.env.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');

if (!process.env.DATABASE_URL) {
  const dataDir =
    process.env.DORMITORY_DATA_DIR ||
    join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'DormitoryManagement');
  const secretsFile = join(dataDir, 'secrets.env');
  if (existsSync(secretsFile)) {
    const url = /^DATABASE_URL=(.+)$/m.exec(readFileSync(secretsFile, 'utf8'))?.[1]?.trim();
    if (url) process.env.DATABASE_URL = url;
  }
}

const prisma = new PrismaClient();

const ROLES = [
  {
    code: 'ADMIN',
    name: 'Администратор',
    description: 'Полный доступ: пользователи, настройки, отчёты, финансы',
  },
  {
    code: 'COMMANDANT',
    name: 'Комендант',
    description: 'Оперативная работа: студенты, заселение, начисления, платежи',
  },
];

async function main() {
  for (const role of ROLES) {
    await prisma.role.upsert({
      where: { code: role.code },
      update: { name: role.name, description: role.description },
      create: { ...role },
    });
  }
  console.log(`Seeded roles: ${ROLES.map((r) => r.code).join(', ')}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
