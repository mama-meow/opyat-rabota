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
| `npm run start` | Запуск собранного приложения (Electron спавнит Backend) |
| `npm run typecheck` | Проверка типов (backend, frontend, electron) |
| `npm test` | Unit-тесты (Jest) + smoke-тест health |
| `npm run secrets:init` | Первая инициализация каталога данных и `secrets.env` |
| `npm run db:setup` | Настройка PostgreSQL: роль `dormitory`, БД `dormitory_db`, `secrets.env` (нужен пароль `postgres` — `DORMITORY_PG_PASSWORD` или интерактивно) |
| `npm run prisma:generate` | Генерация Prisma Client |
| `npm run prisma:migrate` | Применение миграций (DATABASE_URL берётся из `secrets.env`) |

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

## Режимы

- **Локальный (по умолчанию):** Electron + Backend (`127.0.0.1:3200`) + PostgreSQL на одном ПК.
- **LAN:** Backend слушает сетевой адрес; на клиентском ПК — только Desktop Client
  с `backendUrl` в настройках (Electron Store, Q-OPS-03/R-D-15).

## Статус

Этап 1 (каркас) — DONE-каркас: окно, health-check, IPC-мост, пробная multiSchema-миграция.
Бизнес-разделы — Этапы 2–9 по `specification/DEVELOPMENT_PLAN.md`.
