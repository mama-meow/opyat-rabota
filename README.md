# Dormitory Management System

Десктопная система управления студенческим общежитием (Windows).

Спецификация: каталог [`specification/`](specification/) (`PROJECT_SPECIFICATION.md` — первоисточник).

## Стек

- **Desktop:** Electron + TypeScript
- **Frontend:** React + Vite + Tailwind CSS + shadcn/ui + React Router + TanStack Query
- **Backend:** NestJS + Prisma (PostgreSQL 18, схемы `public` и `finance`)
- **Пароли:** bcryptjs (решение Q-TECH-01/R-D-11) 
## Требования

- Node.js 20+
- PostgreSQL 18 — устанавливается **отдельно** до приложения (решение Q-OPS-01/R-D-14);
  приложение проверяет наличие СУБД и показывает инструкцию при ошибке.

## Первичная инициализация

```cmd
npm install
npm run db:setup        :: пароль postgres: DORMITORY_PG_PASSWORD=... или интерактивно
npm run prisma:migrate -- --name init_trial
npm run dev
```

`db:setup` создаёт роль `dormitory` со случайным паролем и БД `dormitory_db`;
пароль роли и JWT-секрет сохраняются только в `%LOCALAPPDATA%\DormitoryManagement\secrets.env`.

## Команды

| Команда | Назначение |
|---|---|
| `npm install` | Установка зависимостей |
| `npm run dev` | Режим разработки: Vite + Backend (tsc watch) + Electron |
| `npm run build` | Сборка frontend, backend и electron |
| `npm run dist` | Прод-сборка + установщик NSIS (`release/*.exe`) |
| `npm run start` | Запуск собранного приложения (Electron спавнит Backend) |
| `npm run typecheck` | Проверка типов (backend, frontend, electron) |
| `npm test` | Unit-тесты (Jest) + smoke-тест health |
| `npm run test:integration` | Интеграционные тесты (временная БД, Supertest) |
| `npm run secrets:init` | Первая инициализация каталога данных и `secrets.env` |
| `npm run db:setup` | Настройка PostgreSQL: роль `dormitory`, БД `dormitory_db`, `secrets.env` (нужен пароль `postgres` — `DORMITORY_PG_PASSWORD` или интерактивно) |
| `npm run db:seed` | Сид ролей ADMIN/COMMANDANT (`prisma/seed.mjs`) |
| `npm run prisma:generate` | Генерация Prisma Client |
| `npm run prisma:migrate` | Применение миграций (DATABASE_URL берётся из `secrets.env`) |
| `npm run verify:stage9` | Полная верификация Э9 (12 сценариев §18, бэкап/restore, безопасность) |
| `npm run verify:stage10` | Верификация Э10 (установщик, первый запуск, обновление) |

## Каталоги данных (Q-OPS-04/R-D-16)

Всё пользовательское — в `%LOCALAPPDATA%\DormitoryManagement`:

```
DormitoryManagement\
├── secrets.env        # пароль PostgreSQL и JWT-секрет (Q-SEC-01/R-D-17, вне репозитория)
├── storage\
│   ├── room-photos\
│   ├── documents\
│   └── backups\       # каталог резервных копий (настраивается)
├── backend.pid
└── settings            # Electron Store (backendUrl, backendPort)
```

Файлы PostgreSQL хранятся в каталоге установки СУБД, не здесь.

## Установка (для пользователя)

Прод-сборка: `npm run dist` → установщик `release/Dormitory Management Setup <версия>.exe`
(NSIS, `electron-builder.yml`). Подробная инструкция для конечного пользователя —
[`resources/INSTALLATION.txt`](resources/INSTALLATION.txt) (та же копия входит в
установщик и открывается из окна-мастера первого запуска).

Первый запуск установленного приложения (Э10, решение R-D-75): проверка
PostgreSQL → окно-мастер «Настроить автоматически» (пароль суперпользователя
создаёт роль/БД и применяет `prisma migrate deploy` + сид) либо «Я настрою сам»
(инструкция + повторная проверка) → создание первого администратора.

## Режимы

- **Локальный (по умолчанию):** Electron + Backend (`127.0.0.1:3200`) + PostgreSQL на одном ПК.
- **LAN:** Backend слушает сетевой адрес; на клиентском ПК — только Desktop Client
  с `backendUrl` в настройках (Electron Store, Q-OPS-03/R-D-15).

## Статус

Этапы 1–9 — DONE (каркас, БД, модули, отчёты, Э9: аудит/бэкапы/безопасность/тесты).
Этап 10 (установщик Windows, инициализация PostgreSQL, §19) — выполняется.
Детали этапов — `specification/DEVELOPMENT_PLAN.md`.
