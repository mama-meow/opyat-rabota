# ARCHITECTURE.md — Архитектура Dormitory Management System

**Версия документа:** 1.0 (ЭТАП 0)
**Статус:** На согласовании
**Основание:** `PROJECT_SPECIFICATION.md` v1.0
**Связанные документы:** `DATABASE_DESIGN.md`, `API_SPECIFICATION.md`, `DEVELOPMENT_PLAN.md`, `OPEN_QUESTIONS.md`

---

## 1. Общая информация о проекте

### 1.1. Назначение приложения

Dormitory Management System — локальная десктопная информационная система для автоматизации административного управления студенческим общежитием: учёт студентов, корпусов, этажей и комнат, контроль занятости, заселение/выселение, финансовые начисления и платежи, отчётность, журналирование действий.

### 1.2. Основные задачи

- Учёт студентов с историей проживания и финансовой истории.
- Учёт иерархии Dormitory → Building → Floor → Room с интерактивной визуализацией занятости.
- Регистрация заселения, выселения и переселения с защитой от нарушения вместимости.
- Автоматические и ручные начисления, платежи, корректировки, расчёт задолженности.
- Формирование отчётов и экспорт в PDF/Excel.
- Разграничение ролей ADMIN и COMMANDANT, журнал действий (AuditLog).
- Резервное копирование и восстановление данных.

### 1.3. Целевая платформа

| Параметр | Значение |
|---|---|
| ОС | Windows 10 / Windows 11 |
| Язык интерфейса | Русский |
| Режим по умолчанию | Одна рабочая станция: Electron + Backend + PostgreSQL на одном ПК |
| Перспектива | Backend и PostgreSQL на основном компьютере, клиенты через локальную сеть (LAN) |
| Доступ в интернет | Не требуется для основных функций |

### 1.4. Ограничения и условия эксплуатации

- Нет облачных БД, платных API, платных библиотек, микросервисов, Docker в повседневной работе.
- Frontend не имеет прямого доступа к PostgreSQL; SQL-запросы не помещаются в React-компоненты.
- Пароли не хранятся в открытом виде; пароль PostgreSQL не хранится в исходном коде и не передаётся в Renderer.
- Финансовая история и история проживания не удаляются при архивировании студента.
- Учитывать 152-ФЗ при эксплуатации в РФ (см. `OPEN_QUESTIONS.md`, Q-OPS-05).

---

## 2. Технологический стек

### 2.1. Состав и обоснование

| Область | Технология | Обоснование выбора |
|---|---|---|
| **Frontend** | React | Утверждён в ТЗ; экосистема, декларативный UI |
| | TypeScript | Утверждён; типизация across frontend/backend/shared |
| | Vite | Утверждён; быстрая сборка и HMR для renderer |
| | Tailwind CSS | Утверждён; утилитарная стилизация, дизайн-токены через CSS-переменные |
| | shadcn/ui | Утверждён; переиспользуемые UI-компоненты поверх Tailwind без vendor-lock |
| | TanStack Table | Утверждён; сложные таблицы, фильтрация, сортировка на клиенте |
| | TanStack Query | Согласован (Q-TECH-03, R-D-12); серверные данные: кэш, рефетч, запросы и мутации |
| | Recharts | Утверждён; графики Dashboard |
| | React Router | Утверждён; единая сцена с переключением разделов (§13.3 ТЗ) |
| | React Hook Form + Zod | Утверждён; формы и клиентская валидация (UX-уровень; источник истины — Backend) |
| **Desktop** | Electron | Утверждён; десктопное окно, IPC, управление дочерним процессом Backend |
| | Electron Builder | Утверждён; сборка Windows-установщика (NSIS) |
| **Backend** | Node.js + TypeScript | Утверждён; единый язык с frontend |
| | NestJS | Утверждён; модульная структура (Modular Monolith), DI, Guards/Interceptors |
| | REST API | Утверждён; простота, отладка, будущее LAN-подключение |
| | Prisma ORM + Prisma Migrate | Утверждён; типизированные запросы, миграции, поддержка multiSchema |
| | class-validator + class-transformer | Утверждён; валидация DTO на входе |
| **Database** | PostgreSQL 18 | Утверждён; надёжность, транзакции, partial-индексы, schemas (`public`, `finance`) |
| **Пароли** | bcryptjs (pure-JS) | Согласовано (Q-TECH-01, R-D-11): без нативных модулей, совместим с Electron; отклонение от списка ТЗ разрешено |
| **Даты** | date-fns | Утверждён; лёгкая работа с датами на frontend |
| **Иконки** | Lucide React | Утверждён |
| **Локальные настройки** | Electron Store | Утверждён; некритичные настройки renderer/main (тема, backendUrl) |
| **PDF** | PDFKit | Утверждён; генерация на Backend; **требуется TTF-шрифт с кириллицей** в `resources/fonts/` (предположение: свободный шрифт, например, Roboto/Open Sans) |
| **Excel** | ExcelJS | Утверждён; экспорт XLSX |
| **Экспорт/данные** | Формирование файлов только на Backend | §1.1.10 ТЗ — бизнес-логика не дублируется |

### 2.2. Версии и проверка совместимости

- Точные версии пакетов фиксируются в `package.json` на **Этапе 1**.
- **Предположение (проверить на Этапе 1):** multiSchema в Prisma доступен стабильно в актуальной LTS-версии Prisma 6; конфигурация `schemas = ["public", "finance"]` в `datasource`.
- **Решено (Q-OPS-01, R-D-14):** PostgreSQL 18 устанавливается отдельно до установки приложения; приложение проверяет наличие СУБД и доступность подключения, при отсутствии — понятное объяснение и инструкция по установке.

---

## 3. Общая архитектура

### 3.1. Тип архитектуры

**Modular Monolith** с разделением на три части desktop-контура и один Backend-процесс:

- Все бизнес-модули — в одном NestJS-приложении, логически изолированы (по модулям NestJS).
- Клиент-серверная готовность (Client-Server Ready): адрес Backend задаётся конфигурацией, архитектура не зависит от того, локален ли Backend.

### 3.2. Основные компоненты и ответственность

| Компонент | Процесс | Ответственность |
|---|---|---|
| **Electron Main** | Главный процесс Electron | Создание окна, lifecycle приложения, spawn/kill Backend, health-check, IPC-мост к REST API, диалоги сохранения файлов, single-instance lock |
| **Electron Preload** | Скрипт изоляции | `contextBridge`: ограниченный白-лист API для Renderer (без доступа к Node.js и ФС) |
| **React Renderer** | Изолированный рендерер | UI, маршрутизация, формы, таблицы, графики; **без** прямых HTTP и FS |
| **Backend (NestJS)** | Отдельный дочерний процесс | Бизнес-логика, валидация, RBAC, финансовые расчёты, отчёты, аудит, Prisma |
| **PostgreSQL** | Отдельная служба ОС (не управляется Electron) | Хранение данных, транзакции, индексы, схемы `public` и `finance` |
| **Файловое хранилище** | Файловая система | `storage/`: фотографии комнат, документы студентов, резервные копии |

### 3.3. Взаимодействие компонентов

Основная цепочка (§4 ТЗ):

```
React Renderer → Preload/IPC → Electron Main → REST API (HTTP) → NestJS → Prisma → PostgreSQL
```

- Renderer **не** выполняет HTTP-запросы напрямую: все вызовы идут через whitelisted IPC-методы preload; Electron Main выполняет HTTP к `backendUrl`.
- Файловые операции (загрузка фото/документов, сохранение экспорта) — через IPC: Main использует `dialog` и сетевой слой; Renderer получает только результаты и метаданные.
- Backend запускается Electron Main как дочерний процесс; **не** запускается несколько экземпляров.

### 3.4. Схема архитектуры (Mermaid)

```mermaid
flowchart TB
    subgraph Desktop["Desktop Client (Electron)"]
        subgraph Renderer["Renderer Process (изолирован)"]
            UI["React UI<br/>pages / components / forms"]
        end
        PL["Preload<br/>contextBridge · white-list IPC"]
        MAIN["Main Process<br/>window · spawn/kill Backend<br/>HTTP-мост · dialogs · single-instance"]
    end

    subgraph Backend["Application Backend (отдельный процесс)"]
        CTRL["Controllers · DTO validation"]
        GUARD["Guards: JWT + Roles<br/>Interceptors: audit · errors"]
        SVC["Services: students · rooms<br/>accommodation · finance · reports"]
        PR["Prisma Client"]
    end

    subgraph DB["PostgreSQL 18 (служба ОС)"]
        SCH1["schema: public"]
        SCH2["schema: finance"]
    end

    FS[("storage/<br/>room-photos · documents · backups")]

    UI <-->|"IPC (white-list)"| PL
    PL <--> MAIN
    MAIN <-->|"REST /api/v1 (HTTP, backendUrl)"| CTRL
    CTRL --> GUARD --> SVC --> PR
    PR --> SCH1
    PR --> SCH2
    SVC --> FS
    MAIN -->|"spawn / kill (только свой PID)"| Backend
    MAIN -->|"не завершает"| DB
```

> **Примечание:** блок `spawn/kill` относится к запуску всего Backend-процесса Electron'ом; PostgreSQL управляется системой/установщиком, Electron его не останавливает (§4.2 ТЗ).

### 3.5. Схема работы в LAN (будущее)

```mermaid
flowchart LR
    subgraph Host["Основной компьютер общежития"]
        PG["PostgreSQL"]
        BE["NestJS Backend<br/>listen: 0.0.0.0:PORT (LAN-режим)"]
        EL1["Electron Client 1"]
    end
    subgraph Client2["Второй компьютер"]
        EL2["Electron Client 2<br/>backendUrl = http://HOST:PORT"]
    end
    EL1 --> BE
    EL2 -->|"HTTP через LAN"| BE
    BE --> PG
```

- Режим (localhost / LAN) определяется конфигурацией `backendUrl` и `bindAddress` (см. `OPEN_QUESTIONS.md` Q-TECH-05: TLS в LAN).

---

## 4. Архитектура Frontend

### 4.1. Организация React-приложения

Каталог `src/frontend/`:

| Путь | Назначение |
|---|---|
| `app/` | Корневой компонент, провайдеры (роутер, тема, уведомления), точка входа |
| `layouts/` | Основной layout: левая панель навигации, верхняя панель, контентная область (§13.3) |
| `pages/` | Страницы-разделы: Dashboard, Students, Buildings (Corpus), Accommodation, Finance, Reports, Settings, Login |
| `components/` | Переиспользуемые UI-компоненты (на базе shadcn/ui) |
| `hooks/` | Хуки: `useApi`, `usePagination`, `useConfirm`, `useTheme` и др. |
| `services/` | Клиент API: вызовы IPC-моста, типизация ответов, маппинг ошибок |
| `types/` | Локальные типы UI; общие доменные типы — в `src/shared/types` |
| `styles/` | Глобальные стили, CSS-переменные светлой/тёмной темы |

### 4.2. Страницы и модули

| Раздел (роут) | Содержание |
|---|---|
| `/login` | Авторизация |
| `/` | Dashboard: карточки, графики (Recharts), последние события |
| `/students` | Список, поиск, фильтры; карточка студента (`/students/:id`) |
| `/buildings` | Корпуса, этажи, комнаты; карточка комнаты (`/rooms/:id`); линейная визуализация |
| `/accommodation` | Заселение, выселение, переселение, история |
| `/finance` | Тарифы, начисления, платежи, корректировки, задолженности, аналитика |
| `/reports` | Формирование и экспорт отчётов |
| `/settings` | Пользователи, настройки, резервные копии (доступ ADMIN) |

Роутинг — React Router, единая основная сцена (без отдельных окон Windows на операции).

### 4.3. Компонентный подход

- UI-примитивы — shadcn/ui (Button, Dialog, Table, Form и т.д.) поверх Tailwind.
- Сложные таблицы — TanStack Table (фильтры, сортировка, пагинация).
- Формы — React Hook Form + Zod-схемы (зеркалят, но **не заменяют** серверную валидацию).
- Состояния загрузки/пустые состояния/ошибки/подтверждения опасных действий — обязательные UX-состояния (§13.4).

### 4.4. Управление состоянием

- **Локальное состояние компонентов** + React Context для глобальных клиентских состояний (аутентифицированый пользователь, тема, уведомления).
- **Серверные данные** — через TanStack Query (разрешён, Q-TECH-03/R-D-12): кэширование, рефетч, запросы и мутации; слой `services/` поверх IPC. TanStack Table — отдельно, для таблиц.
- Бизнес-состояние (задолженность, занятость) **не хранится** на клиенте как источник истины — всегда запрашивается у Backend.

### 4.5. Валидация форм

- Клиентская: Zod + React Hook Form (мгновенная обратная связь).
- Серверная: class-validator DTO — **обязательна**, клиентская валидация не считается защитой (§1.1.10: логика не дублируется; клиентская валидация — UX).

### 4.6. Работа с REST API

- Renderer вызывает только `window.dormitoryApi.*` (preload).
- Preload exposes: `request({ method, path, body?, query?, headers? })`, `selectDirectory()`, `selectFile()`, `saveFile({ defaultName, filters, data })`, `uploadFile(...)`, `getAppInfo()`, события `backend:status`.
- Main выполняет HTTP к `backendUrl` (из Electron Store / конфигурации), добавляет `Authorization: Bearer`, преобразует ошибки в единый формат.
- Подробности форматов — в `API_SPECIFICATION.md` (разделы 6–7, 22–23).

---

## 5. Архитектура Electron

### 5.1. Main Process (`electron/main.ts`)

Ответственности:

1. `app.requestSingleInstanceLock()` — защита от двух экземпляров.
2. Загрузка конфигурации (Electron Store): `backendUrl`, `backendPort`, `backendMode` (`local` | `lan`).
3. **Первичная инициализация PostgreSQL** (prod + `local`, §9.6): проверка СУБД, `prisma migrate deploy`, сид; при проблемах — диалог/окно-мастер (`electron/first-run/`).
4. **Запуск Backend** (см. §5.4).
5. Создание `BrowserWindow` с политиками безопасности.
6. Регистрация IPC-обработчиков (white-list).
7. Мониторинг состояния Backend; при падении — перезапуск/экран ошибки.
8. При выходе: корректное завершение **только** дочернего процесса Backend.

### 5.2. Renderer Process

- `webPreferences`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` (подтверждено на Этапе 1: white-list preload через `contextBridge` работает в sandbox), `preload` — путь к собранному `preload.js`.
- CSP для `index.html` (разрешён только локальный ресурс, без远程-скриптов — отсутствие интернета — норма).

### 5.3. Preload и IPC

- Только `contextBridge.exposeInMainWorld('dormitoryApi', {...})`.
- Разрешённые операции (白-лист):
  - `backend.request(...)` — прокси REST;
  - `backend.status()` / подписка на события статуса;
  - `files.upload(...)` / `files.save(...)` / `files.pick(...)` — через Main;
  - `backups.restore(backupId)` — подготовленное восстановление БД (Этап 9): только `backendMode === 'local'`, аргумент — UUID; стоп Backend → `pg_restore --clean --if-exists --dbname` → замена `<dataDir>/storage` → старт → health; complete/abort — через REST (`backend.request`);
  - `app.getInfo()`, `app.openExternal()` (только https, если потребуется).
- Запрещено: `require`, произвольный FS, произвольный `child_process`, любые не описанные методы.
- Каждый IPC-канал валидирует аргументы (схема на стороне Main).

### 5.4. Запуск и завершение Backend

```mermaid
sequenceDiagram
    participant M as Electron Main
    participant B as Backend (NestJS)
    participant P as PostgreSQL (служба ОС)

    M->>M: app ready, single-instance lock
    M->>B: GET {backendUrl}/api/v1/health (timeout 1 c)
    alt Backend уже запущен (чужой/наш)
        B-->>M: 200 { status, db: "up" }
    else Backend не отвечает (local mode)
        M->>B: spawn дочерний процесс<br/>ELECTRON_RUN_AS_NODE=1 → dist backend entry
        loop polling /health до 30 с
            M->>B: GET /api/v1/health
        end
        B-->>M: 200 { status, db: "up" }
    end
    alt db: "down"
        M->>M: модальное окно ошибки PostgreSQL<br/>инструкция по установке/запуску службы (Q-OPS-01, решение)
    else ok
        M->>M: открыть окно авторизации
    end
    Note over M: При закрытии приложения:
    M->>B: SIGTERM/kill PID (только если PID наш)
    Note over P: PostgreSQL НЕ завершается
```

Правила:

- **Один экземпляр:** перед spawn — проверка health; если health отвечает — не спавним. Дополнительно — PID-файл/лок в каталоге данных (защита от гонки двух окон).
- **Ожидание готовности:** polling `/api/v1/health` с экспоненциальной паузой, общий таймаут 30 с; эндпоинт возвращает и статус процесса, и результат `SELECT 1` через Prisma.
- **Завершение:** в `before-quit` / `will-quit` — `child.kill()` (на Windows — завершение дерева по PID, который мы заспавнили). Чужой Backend (LAN-клиент) **не** завершается.
- **PostgreSQL:** не является дочерним процессом Electron — не завершается никогда (§4.2 ТЗ).
- **Падение Backend при работе:** Main ловит событие `exit` дочернего процесса → показывает состояние «Backend недоступен» + предложение перезапуска.

### 5.5. Настройки безопасности

| Мера | Реализация |
|---|---|
| Изоляция контекста | `contextIsolation: true`, `nodeIntegration: false` |
| Sandbox | `sandbox: true`, если совместимо с preload (предположение, проверка Этап 1) |
| Ограниченный IPC | Только описанные в §5.3 методы, валидация аргументов |
| Без прямого FS для Renderer | Диалоги и запись — в Main |
| CSP | Без удалённых источников |
| Секреты | Пароль БД и JWT-секрет — вне кода и вне Renderer (§10.3, Q-SEC-01) |

---

## 6. Архитектура Backend

### 6.1. Модульная структура NestJS

`src/backend/` (по структуре §16 ТЗ):

```
src/backend/
├── main.ts                 # bootstrap NestJS, PORT, bind address
├── app.module.ts
├── modules/
│   ├── auth/               # login, JWT, password hashing
│   ├── users/              # учётные записи, роли
│   ├── students/
│   ├── dormitories/        # Dormitory + Building + Floor (иерархия)
│   ├── buildings/          # (см. примечание ниже)
│   ├── floors/
│   ├── rooms/              # комнаты, фото, карта занятости
│   ├── accommodations/     # заселение/выселение/переселение
│   ├── tariffs/
│   ├── finance/            # charges, payments, adjustments, periods, аналитика
│   ├── reports/            # отчёты + экспорт PDF/XLSX
│   ├── dashboard/
│   ├── audit/
│   ├── backups/
│   └── settings/
├── common/                 # guards, interceptors, filters, decorators, dto
├── config/                 # env, конфигурация, secrets
└── database/               # PrismaService, transactions (withTransaction, lock*), db-errors
```

> **Слой БД (Э2, реализовано):** эталон схемы — `prisma/schema.prisma`; ограничения (CHECK/EXCLUDE/частичные UNIQUE/constraint-триггеры) — SQL-шаг в `prisma/migrations/*`; сид ролей — `prisma/seed.ts` (ADMIN, COMMANDANT; первый администратор — setup-wizard, R-D-37); хелперы — `src/backend/database/{prisma.service,transactions,db-errors}.ts` (транзакции с `FOR UPDATE` в порядке Payment→Charge, маппинг ошибок PostgreSQL → HTTP 409/400); запуск миграций — `scripts/migrate.mjs` (env из `secrets.env`); проверка КП-2 — `scripts/verify-stage2.mjs` (`npm run verify:stage2`: чистая БД, deploy ×2, сид, структурные и негативные проверки).

> **Примечание по структуре ТЗ:** §16 перечисляет `buildings/`, `floors/`, `rooms/` отдельно от `dormitories` отсутствует. Принято: отдельные NestJS-модули `dormitories` (сущность Dormitory), `buildings`, `floors`, `rooms` — как в ТЗ; иерархические запросы могут агрегироваться на уровне сервисов. Это структурное уточнение, не бизнес-правило.

Каждый модуль: `*.controller.ts`, `*.service.ts`, `dto/`, `*.module.ts`. Бизнес-логика — в сервисах; контроллеры — только HTTP-каркас, валидация DTO и вызов guards.

### 6.2. Контроллеры

- Префикс: `/api/v1/<resource>` (см. `API_SPECIFICATION.md` §3).
- Только декораторы + DTO-валидация + вызов сервиса.
- Не содержат Prisma-запросов и бизнес-правил.

### 6.3. Сервисы

- Инкапсулируют бизнес-логику и транзакции Prisma.
- Финансовые операции — в `finance`-сервисах, **только** с `prisma.$transaction`.
- Единые точечные операции (заселение, переселение, платёж, генерация начислений) — отдельные методы-сценарии (§18 API).

### 6.4. DTO

- class-validator + class-transformer (`ValidationPipe` глобально: `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).
- Каждый вводимый параметр — через DTO; body/path/query — не доверяются.

### 6.5. Guards

| Guard | Назначение |
|---|---|
| `JwtAuthGuard` | Проверка `Authorization: Bearer`, срока жизни токена |
| `RolesGuard` + `@Roles('ADMIN', 'COMMANDANT')` | RBAC на уровне маршрута |
| (опц.) `SettingsGuard` | Доступ к админ-операциям настроек |

Права проверяются **только** на Backend (§5 ТЗ); скрытие кнопок — не защита.

### 6.6. Middleware и Interceptors

| Слой | Назначение |
|---|---|
| Middleware (логирование запросов) | method, path, status, duration; **без** тел с ПДн и паролями |
| `AuditInterceptor` | Для мутаций — запись AuditLog (action, entityType, entityId, previous/new values) через сервис аудита |
| `ErrorsInterceptor` + `ExceptionFilter` | Маппинг ошибок Prisma/бизнес-исключений в единый формат ошибок API |
| `IdempotencyInterceptor` (finance) | Проверка `Idempotency-Key` для финансовых POST (§19 API) |

### 6.7. Обработка ошибок

- Единый формат: `{ error: { code, message, details? } }` (см. `API_SPECIFICATION.md` §7).
- Бизнес-исключения: `BusinessRuleException(code, message, httpStatus)`.
- Prisma-ошибки маппятся в `CONFLICT`/`NOT_FOUND`/`VALIDATION_ERROR`; внутренние детали и SQL — **не** отдаются клиенту (§13.4 ТЗ).
- Глобальный `ExceptionFilter` — последняя линия; логирование на Backend.

### 6.8. Аутентификация и авторизация

- **Аутентификация:** `POST /api/v1/auth/login` → проверка bcryptjs → выдача JWT (access token; срок жизни 12 ч — решение Q-TECH-04/R-D-13) + опц. refresh (не требуется ТЗ — без refresh, повторный вход).
- **Авторизация:** роли ADMIN, COMMANDANT (таблица `Role`, два кода). Состав прав — `API_SPECIFICATION.md` и §5 ТЗ.
- Токен хранится в памяти Renderer (state) и/или sessionStorage; в Renderer — не более того (не в electron-store с диска без необходимости — уточнить в Q-SEC-03).

---

## 7. Архитектура базы данных

### 7.1. PostgreSQL

- Одна БД `dormitory_db`, две схемы: `public`, `finance` (§3.4 ТЗ; **не** две независимые БД).
- Подключение: локально (`127.0.0.1`), учётные данные — из конфигурации Backend (не из исходного кода, не из Renderer).
- Подробная схема — `DATABASE_DESIGN.md`.

### 7.2. Prisma

- `prisma/schema.prisma`, `datasource` c `schemas = ["public", "finance"]` (multiSchema).
- Модели finance-сущностей — `@@schema("finance")`.
- Prisma Client — только в Backend.
- Сид ролей (ADMIN/COMMANDANT) — `prisma/seed.mjs` (plain Node, единый для dev и прод: `npm run db:seed`, `prisma.seed`, первый запуск установленного приложения); `prisma` — в production-зависимостях (нужен CLI для `migrate deploy` в проде).
- Генерация клиента `prisma generate` → `node_modules/.prisma` — в прод-пакет копируется отдельно (`extraResources` в `electron-builder.yml`), т.к. коллектор node_modules dot-каталоги не берёт.

### 7.3. Схемы

| Схема | Содержимое |
|---|---|
| `public` | User, Role, Student, Dormitory, Building, Floor, Room, RoomPhoto, Accommodation, AuditLog, Backup, StudentDocument, Setting |
| `finance` | Tariff, Charge, Payment, PaymentAllocation, FinancialAdjustment, FinancePeriod |

### 7.4. Миграции

- Только через `prisma migrate` (§1.1.7 ТЗ: без миграции структура не меняется).
- Один набор миграций в git; порядок применения — последовательный, воспроизводимый.
- Проверка multiSchema — на Этапе 1 (пробная миграция).

### 7.5. Транзакции

- Критические сценарии (заселение, переселение, платёж + аллокация, генерация начислений, закрытие периода, restore) — `prisma.$transaction` + блокировки строк (`SELECT … FOR UPDATE`) там, где нужна сериализация (вместимость, активное заселение).
- Детали — `DATABASE_DESIGN.md` §16 и `API_SPECIFICATION.md` §19–20.

### 7.6. Резервное копирование

- Инструмент: `pg_dump`/`pg_restore` (бинарники установки PostgreSQL — предустановка СУБД, Q-OPS-01/R-D-14).
- Состав копии: дамп `dormitory_db` + `storage/room-photos` + `storage/documents` + конфигурация **без открытых секретов** (§14 ТЗ).
- Метаданные копий — таблица `Backup` (схема `public`).
- Политика (расписание, ретеншен) — Q-BKP-01/Q-BKP-02; до согласования — только ручные копии (см. `DEVELOPMENT_PLAN.md`, Этап 9).

---

## 8. Функциональные модули

| Модуль | Ключевые функции | Основные сущности | Роли |
|---|---|---|---|
| **Dashboard** | Карточки (студенты, проживающие, места, комнаты, должники, сумма долга), графики (динамика заселения, загрузка корпусов, платежи, начисления/поступления), последние события | агрегаты по Student, Accommodation, Room, Charge, Payment, AuditLog | ADMIN, COMMANDANT |
| **Студенты** | CRUD, поиск (ФИО, группа, телефон, документ, комната), фильтры, архив/восстановление, история проживания и финансов, документы | Student, StudentDocument | ADMIN (полный), COMMANDANT (без архивации/удаления — см. Q-USER-01) |
| **Корпуса и комнаты** | Иерархия, CRUD (ADMIN), линейная визуализация этажей, карточка комнаты, фото, вычисляемая занятость | Dormitory, Building, Floor, Room, RoomPhoto | ADMIN (мутации), COMMANDANT (просмотр) |
| **Заселение** | Заселение с 8 проверками (§8.1), выселение, переселение (одна транзакция), история по студенту/комнате | Accommodation | ADMIN, COMMANDANT |
| **Финансы** | Тарифы, авто-начисления (идемпотентность), ручные начисления, платежи (частичные), корректировки/возвраты/отмены компенсациями, задолженность, аналитика, периоды | Tariff, Charge, Payment, PaymentAllocation, FinancialAdjustment, FinancePeriod | Управление — ADMIN; платежи — ADMIN + COMMANDANT (Q-FIN-07) |
| **Отчёты** | Списки студентов/комнат/проживания/финансов; PDF (кириллица) и XLSX; учёт фильтров | агрегаты + файлы | См. Q-USER-02 |
| **Пользователи и роли** | Учётные записи, роли, активация/деактивация, смена/сброс пароля | User, Role | ADMIN |
| **Журнал действий** | Запись мутаций, просмотр (без изменения/удаления через API) | AuditLog | ADMIN |
| **Настройки и бэкапы** | Системные настройки, ручной/авто бэкап, проверка результата, восстановление | Setting, Backup | ADMIN |

Права по каждому маршруту — `API_SPECIFICATION.md` (согласованы с §5 ТЗ).

---

## 9. Работа приложения

### 9.1. Запуск на одном компьютере (локальный режим)

1. Установлены: приложение (Electron), PostgreSQL 18 — отдельно до установки приложения (Q-OPS-01/R-D-14).
2. Запуск ярлыка → Electron Main (§5.4): health-check → spawn Backend → ожидание `/health` → проверка БД → окно входа.
3. Backend слушает `127.0.0.1:<port>` (порт 3200 — решение Q-TECH-04/R-D-13; при занятом порте — понятная ошибка запуска без аварийного завершения приложения).

### 9.2. Проверка готовности Backend

- `GET /api/v1/health` → `{ status: "ok", db: "up" | "down", version }`.
- Таймауты: первый ответ ≤ 30 с от spawn; в работе — health по событию/интервалу (предположение: 30 с).

### 9.3. Обработка недоступности PostgreSQL

- `db: "down"` или spawn-ошибка → экран ошибки на русском: что не так, что делать (установить/запустить службу PostgreSQL — инструкция, Q-OPS-01/R-D-14), кнопка «Повторить».
- Без stack traces и SQL в UI (§13.4).

### 9.4. Подключение второго компьютера (LAN)

- На основном ПК: Backend в режиме `lan` (слушает адрес сети), PostgreSQL локально для Backend.
- На втором ПК: установлен только Desktop Client; в настройках `backendUrl = http://<IP-основного>:<port>` (хранение — Electron Store с UI в настройках — решение Q-OPS-03/R-D-15; локальный режим работает без ручной настройки; Renderer без доступа к ФС и хранилищу).
- Client **не** спавнит Backend в LAN-режиме (health чужого Backend — норма).
- Сетевые требования: открытие порта в межсетевом экране Windows (подсказка в UI), одинаковая версия API.
- Безопасность LAN: HTTP/JWT без TLS до согласования (Q-TECH-05).

### 9.5. Сетевая архитектура будущего расширения

- Не зависит от локальности: единый REST-контракт (`API_SPECIFICATION.md`).
- Масштабирование клиентов — горизонтальное (N Electron → 1 Backend); Backend — один (Modular Monolith).
- Переход PostgreSQL на отдельную машину — смена `DATABASE_URL` Backend (без изменения кода).

### 9.6. Установка, обновление и первый запуск (Этап 10)

- **Установщик:** NSIS через electron-builder (`electron-builder.yml`), команда `npm run dist` → `release/Dormitory Management Setup <версия>.exe`; установка per-user (без прав администратора), тихий режим `/S`, выбор каталога, ярлыки рабочего стола и меню «Пуск».
- **Состав пакета:** `dist-electron`, `dist/frontend`, `dist/backend`, **`dist/shared`** (общий код Backend — модули `dist/backend` require его через `../../..`), `prisma/` (schema, migrations, seed.mjs), `resources/` (INSTALLATION.txt, шрифты), production `node_modules`, в т.ч. Prisma CLI + engines (нужны для `migrate deploy`; интерпретатор — сам Electron через `ELECTRON_RUN_AS_NODE`, системный Node не требуется) и `node_modules/.prisma` (сгенерированный Prisma Client, `extraResources`).
- **Данные — вне пакета:** `%LOCALAPPDATA%\DormitoryManagement` (Q-OPS-04/R-D-16): установка, обновление и удаление приложения данные и БД не затрагивают (`deleteAppDataOnUninstall: false`).
- **Первичная инициализация PostgreSQL (R-D-75, `electron/first-run/`):** до spawn Backend, только prod + `backendMode = local` (dev — npm-скриптами): TCP-проверка СУБД → `prisma migrate deploy` → сид; при недоступности СУБД, неверных данных `secrets.env`, отсутствии роли/БД — диалог с кнопкой «Открыть инструкцию» (`resources/INSTALLATION.txt`, R-D-14) и «Повторить» либо окно-мастер: **«Настроить автоматически»** (однократный ввод пароля суперпользователя → роль/БД со случайным паролем R-D-17, пароль не сохраняется → migrate + сид) или **«Я настрою сам»** (шаблон SQL без пароля роли + «Повторить проверку»). Ядро — `electron/first-run/core.ts` без импорта `electron`: общий код мастера и CLI `scripts/first-run/init-db.ts` (без дублирования); имена роли/БД — только безопасный набор символов, SQL автонастройки — через stdin psql (пароль в env, не в argv).
- **Headless-режим проверки:** `DORMITORY_NO_WINDOW=1` — окна не показываются, ошибки инициализации → журнал `[first-run]` и завершение без диалогов (используется `scripts/verify-stage10.mjs`).
- **Обновление:** установщик запускается поверх старой версии; при первом запуске новой версии миграции применяются автоматически (идемпотентный `migrate deploy`), данные и БД сохраняются (риск R11).
- **Проверка:** `npm run verify:stage10` — тихая установка → состав пакета → автонастройка на временной роли/БД (dev-кластер не затрагивается) → первый запуск/перезапуск/запуск после обновления (health) → отказ при недоступной БД (R-D-14) → офлайн → тихое удаление (ярлык и файлы удалены, данные целы).

---

## 10. Безопасность

### 10.1. Защита персональных данных

- ПДн и финансы — только в PostgreSQL и в `storage/` (ACL каталогов приложения).
- Логи запросов и AuditLog — без паролей, без избыточных ПДн (§12 ТЗ).
- Учитывать 152-ФЗ: роли, журналирование, резервное копирование, контроль доступа (см. Q-OPS-05).

### 10.2. Хранение паролей

- Пароли пользователей — bcryptjs-хеш (решение Q-TECH-01/R-D-11); соль — штатно библиотеки.
- Секреты PostgreSQL и JWT (решение Q-SEC-01/R-D-17): при первом запуске генерируются случайный пароль PostgreSQL и JWT-секрет; хранятся в `secrets.env` в каталоге данных `%LOCALAPPDATA%\DormitoryManagement` (вне репозитория и вне Renderer), доступ ограничен через Windows ACL; передаются Backend через переменные окружения при spawn; отсутствующий/повреждённый файл — безопасная обработка с понятным сообщением.

### 10.3. Управление сессиями

- JWT с истечением (12 ч, Q-TECH-04/R-D-13); выход — инвалидация на клиенте + хранение `tokenVersion` в User для принудительного отзыва (решение Q-TECH-04/R-D-13).
- Один пользователь может иметь несколько сессий (не запрещено ТЗ).

### 10.4. Проверка ролей

- `@Roles` на каждом маршруте, кроме `auth/login` и `auth/me`; отказ 403 с кодом `FORBIDDEN`.
- Тест: «Комендант не может выполнить административное удаление» (§18 ТЗ).

### 10.5. Защита API

- Валидация DTO, параметризованные запросы через Prisma (защита от SQL-инъекций), rate-limit предположительно не критичен локально (Q-TECH-06), `Idempotency-Key` для финансовых операций, единый error-filter.

### 10.6. Защита IPC

- White-list методов, валидация payload, отсутствие `ipcMain.handle` с произвольным выполнением, без `remote`.

### 10.7. Работа с файлами

- Запись/чтение — только Main (Electron) и Backend; Renderer — через IPC-контракт.
- Пути в БД — **относительные** (от корня `storage/`), без абсолютных путей как единственного ключа (§7.6 ТЗ).
- Валидация загружаемых файлов: тип (изображения: png/jpg/webp — предположение, Q-DOC-03), размер (лимит — Q-DOC-03), генерация безопасных имён, запрет `..` в путях.

---

## 11. Хранение файлов и документов

### 11.1. Организация файловой структуры

```
<каталог данных приложения>/          # решение: %LOCALAPPDATA%/DormitoryManagement (Q-OPS-04, R-D-16)
├── config/
│   ├── app-config.json               # backendUrl, port, mode (без секретов)
│   └── secrets.env                   # DATABASE_URL, JWT_SECRET (права: только владелец)
├── storage/
│   ├── room-photos/<roomId>/<uuid>.<ext>
│   ├── student-documents/<studentId>/<uuid>.<ext>
│   └── backups/<backupId>/
│       ├── dormitory_db.dump
│       ├── files/                    # копии storage/room-photos, student-documents
│       └── manifest.json             # метаданные без секретов
└── logs/                             # ротация (предположение)
```

> В репозитории разработки — `storage/` и `resources/` (шрифты, иконки); в рантайме — каталог данных приложения (§16 ТЗ: `resources/`, `storage/`). Каталоги создаются при первом запуске; права доступа — только текущий пользователь Windows (Q-OPS-04/R-D-16). Каталог резервных копий — настраиваемый (по умолчанию `storage/backups/`). Файлы PostgreSQL хранятся отдельно, в стандартном каталоге данных СУБД.

### 11.2. Фотографии комнат

- Хранение: ФС; в `RoomPhoto` — `filePath` (относительный), `mimeType`, `sizeBytes`, `isMain`.
- Несколько фото на комнату; одна главная (application-level инвариант + частичный уникальный индекс — `DATABASE_DESIGN.md`).

### 11.3. Документы студентов

- Аналогично: `StudentDocument` + файл в `storage/student-documents/`.

### 11.4. Метаданные и пути

- Абсолютный путь вычисляется как `base storage path + filePath`; в БД — только относительная часть.
- При переносе/restore — базовый путь берётся из конфигурации среды.

---

## 12. Экспорт и отчётность

- Формирование **только** на Backend: PDFKit (TTF-шрифт для кириллицы), ExcelJS (XLSX, автофильтры, типы, итоги).
- Учёт активных фильтров пользователя: фильтры передаются в query/DTO отчёта.
- Доставка файла: Renderer → IPC `files.save` → Main запрашивает Backend → получает буфер → `dialog.showSaveDialog` → запись.
- Отчёты и маршруты — `API_SPECIFICATION.md` §16.16; реализация — Этап 8.

---

## 13. Резервное копирование и восстановление

| Аспект | Решение |
|---|---|
| Типы | Ручной (ADMIN, кнопка) и автоматический по расписанию `backup.schedule` (Settings §16.19): 1 AUTO-запуск в сутки, пропущенный выполняется при старте Backend (catch-up) `[R-D-69]` |
| Состав | `pg_dump -Fc` БД + `storage/` фото/документов + `manifest.json` без секретов |
| Проверка | Статус в `Backup` (RUNNING→COMPLETED/FAILED): exit code, размер, `pg_restore --list`, sha256; ошибки — без путей/секретов `[R-D-71]` |
| Восстановление | Пошагово `[R-D-71]`: prepare на Backend (maintenance=true + план `<dataDir>/backups/.restore-plan.json` + состояние в Setting `system.restore` — переживает рестарт) → Electron IPC `backups:restore` (стоп Backend → `pg_restore` → замена `storage/` → старт) → complete/abort (снятие maintenance, согласование строки копии с диском). Мутации в maintenance блокирует `MaintenanceGuard` (422) |
| Ретеншен | Автоудаление **запрещено**; удаление только ADMIN, нельзя удалять RUNNING `[R-D-70]` |
| Обновление приложения | Данные в `%LOCALAPPDATA%\DormitoryManagement` и PostgreSQL — не удаляются установщиком (Этап 10) |

Детали операций — `API_SPECIFICATION.md` §16.18, §18.9.

---

## 14. Структура каталогов проекта

```
dormitory-management/
├── electron/
│   ├── main.ts                  # Main Process: окна, first-run, spawn Backend, IPC
│   ├── backend.ts               # BackendManager: health-check, spawn/kill, PID-файл
│   ├── preload.ts               # contextBridge white-list
│   ├── ipc/                     # обработчики IPC-каналов
│   ├── first-run/               # инициализация PostgreSQL (Э10, R-D-75)
│   │   ├── core.ts              #   ядро без импорта electron (общее с CLI)
│   │   ├── wizard.ts            #   окно-мастера «авто / я настрою сам»
│   │   ├── index.ts             #   оркестратор ensureDatabaseReady (headless)
│   │   └── preload.ts           #   preload окна мастера
│   ├── secrets.ts               # каталоги данных, secrets.env (R-D-17)
│   └── config.ts                # чтение Electron Store / путей
├── src/
│   ├── frontend/
│   │   ├── app/                 # корень React, провайдеры
│   │   ├── components/          # UI-компоненты
│   │   ├── layouts/             # sidebar/topbar layout
│   │   ├── pages/               # разделы приложения
│   │   ├── hooks/               # клиентские хуки
│   │   ├── services/            # клиент API (через IPC)
│   │   ├── types/               # типы UI
│   │   └── styles/              # темы, CSS-переменные
│   ├── backend/
│   │   ├── main.ts              # bootstrap NestJS
│   │   ├── app.module.ts
│   │   ├── modules/             # auth users students dormitories buildings
│   │   │                        # floors rooms accommodations tariffs finance
│   │   │                        # reports dashboard audit backups settings
│   │   ├── common/              # guards, interceptors, filters, decorators
│   │   ├── config/              # env, secrets
│   │   └── database/            # PrismaService, transactions, db-errors
│   └── shared/
│       ├── types/               # общие доменные типы (frontend ↔ backend)
│       └── constants/           # роли, статусы, коды ошибок
├── prisma/
│   ├── schema.prisma            # эталон схемы (Э2)
│   ├── seed.mjs                 # сид ролей (plain Node, dev и прод)
│   └── migrations/
├── resources/
│   ├── INSTALLATION.txt         # инструкция для пользователя (R-D-14, Э10)
│   ├── fonts/                   # TTF для PDFKit (кириллица)
│   └── icons/
├── storage/                     # разработка: фото, документы, бэкапы (gitignored)
├── tests/
│   ├── unit/
│   ├── integration/
│   └── e2e/                     # (опц.) сценарии
├── scripts/                     # migrate/setup-db, verify-stage2…10 (КП),
│                                # first-run/init-db.ts (CLI автонастройки, Э10)
├── package.json
├── tsconfig.json (+ проекты: electron, frontend, backend)
├── vite.config.ts
├── electron-builder.yml
├── README.md
├── PROJECT_SPECIFICATION.md
├── ARCHITECTURE.md              # настоящий документ
├── DATABASE_DESIGN.md
├── API_SPECIFICATION.md
├── DEVELOPMENT_PLAN.md
└── OPEN_QUESTIONS.md
```

Назначение каталогов — по таблицам §4 и §6. Логическое разделение Frontend / Backend / Desktop сохраняется (§16 ТЗ); структура может быть уточнена при инициализации без нарушения этого разделения.

---

## 15. Масштабирование и дальнейшее развитие

- **LAN-клиенты:** без изменения Backend (REST-контракт), только конфигурация клиента.
- **Новые модули:** добавление NestJS-модуля и роутов API без изменения ядра (Modular Monolith).
- **Несколько общежитий:** сущность Dormitory уже в модели; фильтрация по dormitoryId — точка расширения.
- **Отчётность:** новые шаблоны PDF/XLSX — в модуле reports.
- **Не планируется на данном этапе:** микросервисы, облако, мобильные клиенты, браузерный доступ (§2.1 ТЗ).

---

## 16. Архитектурные риски и ограничения

| # | Риск | Влияние | Митигация |
|---|---|---|---|
| R1 | ~~Нативные модули bcrypt/argon2 vs ABI Electron~~ **закрыт** (Q-TECH-01/R-D-11) | Этап 1, сборка | Решено: pure-JS `bcryptjs` — нативных модулей нет, совместим с Electron |
| R2 | ~~Поставка PostgreSQL на целевом ПК~~ **смягчён** (Q-OPS-01/R-D-14) | Этап 1, 10 | Решено: предустановка PostgreSQL 18 отдельно; приложение проверяет наличие/подключение, инструкция по установке |
| R3 | ~~multiSchema Prisma — совместимость версии~~ **закрыт** (Э2/КП-2) | Этап 1–2 | Проверено: Prisma 6.19.3, `schemas = ["public","finance"]`, `migrate deploy` идемпотентен |
| R4 | PDFKit + кириллица | Этап 8 | TTF в `resources/fonts`, тест генерации |
| R5 | Restore БД при живом Backend | Этап 9 | Maintenance-режим, остановка Backend, пошаговая процедура |
| R6 | Гонки при заселении (вместимость, двойное заселение) | Этап 6–7 | Частичный UNIQUE + EXCLUDE + отложенный триггер вместимости + `FOR UPDATE` в транзакции; тест §18 |
| R7 | Идемпотентность авто-начислений при сбое | Этап 7 | `ux_charges_active_auto` (accommodationId, financePeriodId) WHERE type=AUTO AND status=ACTIVE; транзакция на период |
| R8 | LAN без TLS | Будущее | Q-TECH-05: согласовать угрозы; опция — self-signed/HTTPS позже |
| R9 | ~~Отсутствие согласованной финансовой модели~~ **закрыт** (Q-FIN-01…06/09/10/12 — R-D-18…26) | Этап 2, 7 | Модель согласована и реализована в схеме Э2 (КП-2 — 38/38); реализация сервисов — Этап 7 |
| R10 | Дублирование логики клиент/сервер | Всегда | Правило §1.1.10; code review; тесты на Backend |
| R11 | Потеря данных при обновлении | Этап 10 | Данные вне каталога установки; проверка сценария обновления |

---

## 17. Принятые решения и нерешённые вопросы

### 17.1. Принятые решения (в рамках ТЗ, не бизнес-правила)

| # | Решение | Основание |
|---|---|---|
| D1 | Разделение статуса комнаты: `condition` (AVAILABLE/MAINTENANCE/CLOSED) + вычисляемая занятость | §7.4 ТЗ прямо требует раздельного учёта |
| D2 | Все HTTP Renderer → через IPC-мост Main | §4 ТЗ (цепочка Renderer → IPC → Main → REST) |
| D3 | Backend — дочерний процесс Electron через `ELECTRON_RUN_AS_NODE=1` | §3.3, §4.2 ТЗ; не требует отдельной установки Node |
| D4 | Схемы БД: `public` + `finance` в одной БД | §3.4 ТЗ |
| D5 | Финансовые записи неизменяемы; исправления — компенсирующие FinancialAdjustment | §9.5 ТЗ |
| D6 | Аудит — интерцептор мутаций; API без PATCH/DELETE для AuditLog | §12 ТЗ |
| D7 | `Setting`-таблица для политик (бэкап, начисления), читаемых Backend | §9.2 «политика настраиваемая», §14 ТЗ |
| D8 | Экспорт файлов: генерация на Backend, сохранение через диалог Main | §1.1.10, §10.1 ТЗ |
| D9 | Удаление корпусов/этажей/комнат API не предусмотрено: CRUD = Create/Read/Update без Delete, FK `RESTRICT` | В ТЗ не поименовано — Q-ROOM-04, решение R-D-46 (DECIDED 15.12.2026) |
| D10 | Библиотека паролей — `bcryptjs` (согласованное отклонение от списка ТЗ) | Q-TECH-01, R-D-11 |
| D11 | Разрешён TanStack Query для серверных данных; TanStack Table — отдельно | Q-TECH-03, R-D-12 |
| D12 | Backend port 3200; JWT TTL 12 ч; отзыв — `tokenVersion`; занятый порт — понятная ошибка | Q-TECH-04, R-D-13 |
| D13 | PostgreSQL 18 — предустановка отдельно; проверка наличия и понятная ошибка + инструкция | Q-OPS-01, R-D-14 |
| D14 | `backendUrl` LAN-клиента — Electron Store с UI настроек; локальный режим без ручной настройки | Q-OPS-03, R-D-15 |
| D15 | Каталог данных — `%LOCALAPPDATA%\DormitoryManagement`; создание каталогов при первом запуске, ACL, настраиваемый каталог бэкапов | Q-OPS-04, R-D-16 |
| D16 | Секреты: генерация пароля БД и JWT-секрета при первом запуске; `secrets.env` вне репозитория, Windows ACL, env при spawn | Q-SEC-01, R-D-17 |
| D17 | Схема БД: `prisma/schema.prisma` + SQL-миграции ограничений (CHECK/EXCLUDE/частичные UNIQUE/constraint-триггеры); воспроизводимость на чистой БД — `npm run verify:stage2` (КП-2) | DEVELOPMENT_PLAN §Э2; ТЗ §3.4, §8, §9 |
| D18 | Хелперы Backend: `withTransaction` + блокировки строк (`lockPayment`/`lockCharge`/`lockRoom`, порядок Payment→Charge); маппинг ошибок PostgreSQL → HTTP (23505/23P01/23503 → 409, 23514 → 400, инварианты P0001 → 409) | R-D-18…26; тесты §18 ТЗ |

### 17.2. Нерешённые вопросы

Полный перечень — `OPEN_QUESTIONS.md`. Блокирующие вопросы по этапам — `OPEN_QUESTIONS.md` §3 (авторитетный список): до Этапа 1 — **нет** (DECIDED 10.12.2026); до Этапа 2 — **нет** (Q-FIN-01…06/09/10/12, Q-ROOM-01…03/05, Q-STU-05…08, Q-ACC-04, Q-DOC-03, Q-OPS-02 — DECIDED 13–14.12.2026); до Этапа 3 — **нет** (Q-USER-04 — DECIDED 14.12.2026); до Этапа 4 — **нет** (Q-USER-01, Q-ACC-05, Q-STU-02, Q-DOC-04, документы — DECIDED 15.12.2026 R-D-39…44; реализация DELETE студентов отложена R-D-41); до Этапа 8 — Q-USER-02.

---

*Документ согласуется с `DATABASE_DESIGN.md` (сущности/поля), `API_SPECIFICATION.md` (маршруты/роли), `DEVELOPMENT_PLAN.md` (этапы), `OPEN_QUESTIONS.md` (вопросы). При расхождении приоритет — у PROJECT_SPECIFICATION.md, затем — согласованные ответы в OPEN_QUESTIONS.md.*
