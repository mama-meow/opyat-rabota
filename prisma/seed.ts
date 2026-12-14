/**
 * Сид Этапа 2 (DEVELOPMENT_PLAN §Э2 п.4, Q-OPS-02):
 * справочник ролей ADMIN и COMMANDANT. Идемпотентен (upsert по code).
 * Первый администратор создаётся setup-wizard Electron (Э7+), не здесь.
 * Запуск: npm run db:seed (prisma migrate dev запускает автоматически).
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';

// DATABASE_URL из secrets.env, если не задан в окружении (как в scripts/migrate.mjs)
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
] as const;

async function main(): Promise<void> {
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
