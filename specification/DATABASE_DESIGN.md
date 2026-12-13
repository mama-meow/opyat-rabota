# DATABASE_DESIGN.md — Проектирование базы данных Dormitory Management System

**Версия документа:** 1.0 (ЭТАП 0)
**Статус:** На согласовании
**Основание:** `PROJECT_SPECIFICATION.md` v1.0, `ARCHITECTURE.md`
**Связанные документы:** `API_SPECIFICATION.md`, `OPEN_QUESTIONS.md`

> **Пометки:** `[ТЗ]` — прямо предусмотрено спецификацией. `[ПРИНЯТО]` — архитектурное решение, вытекающее из ТЗ. `[ПРЕДПОЛОЖЕНИЕ]` — техническое предположение, требующее проверки. `[ВОПРОС: id]` — вариант, требующий согласования (см. `OPEN_QUESTIONS.md`).

---

## 1. Общая концепция базы данных

- Одна локальная база данных PostgreSQL `dormitory_db`.
- Логическое разделение по схемам PostgreSQL: `public` и `finance` `[ТЗ §3.4]` (не две независимые базы).
- Модель: 3НФ с точечной денормализацией там, где это оправдано (снимок суммы в `Charge`).
- Источник истины по состоянию проживания — записи `Accommodation`; **занятость комнат не хранится дублирующим полем**, а вычисляется `[ТЗ §7.4]`.
- Задолженность **не хранится** как изменяемое поле — вычисляется из начислений, платежей и корректировок `[ТЗ §9.4]`.
- Финансовые записи неизменяемы после создания; ошибки исправляются компенсирующими записями `[ТЗ §9.5]`.
- Мягкое удаление студентов (архив) без удаления связанных исторических данных `[ТЗ §6.3]`.

---

## 2. Выбор PostgreSQL и обоснование

| Критерий | Обоснование |
|---|---|
| Требование ТЗ | Утверждён PostgreSQL 18 `[ТЗ §3.4]` |
| Транзакции ACID | Финансовые операции и заселение требуют атомарности |
| Partial-индексы | Единственное активное заселение студента, единственная главная фотография |
| Схемы (schemas) | Требуемое логическое разделение `public` / `finance` |
| `NUMERIC` | Точные денежные вычисления без артефактов float |
| JSONB | Previous/new values в AuditLog |
| Локальная работа | Служба на том же ПК; не требует Docker/облака `[ТЗ §2.1]` |

---

## 3. Подход к использованию Prisma ORM

- Prisma — единственный способ доступа к БД из Backend; сырые SQL-запросы — только там, где API Prisma недостаточно (частичные уникальные индексы в миграциях — через SQL в миграции).
- `datasource` настраивается с `schemas = ["public", "finance"]` (multiSchema) `[ПРЕДПОЛОЖЕНИЕ: поддерживается стабильно в Prisma 6 — проверить на Этапе 1]`.
- Модели finance-сущностей помечаются `@@schema("finance")`.
- Prisma Migrate — единственный механизм изменения схемы `[ТЗ §1.1.7]`.
- Prisma Client используется только в Backend-процессе; Frontend — никогда.

---

## 4. Организация схем базы данных

| Схема | Таблицы |
|---|---|
| `public` | `Role`, `User`, `Student`, `StudentDocument`, `Dormitory`, `Building`, `Floor`, `Room`, `RoomPhoto`, `Accommodation`, `AuditLog`, `Backup`, `Setting` |
| `finance` | `Tariff`, `Charge`, `Payment`, `PaymentAllocation`, `FinancialAdjustment`, `FinancePeriod` |

Права БД: подключение от имени владельца схемы (предположение); отдельная read-only роль не требуется для v1.

---

## 5. Общие правила именования

| Объект | Правило | Пример |
|---|---|---|
| Таблицы | Имя модели Prisma (PascalCase, единственное число) — совпадает с именем таблицы без `@@map` | `Student`, `FinancialAdjustment` |
| Поля | camelCase | `checkInDate`, `paymentMethod` |
| PK | `id` | `id UUID` |
| FK | `<Сущность>Id` | `studentId`, `floorId` |
| Статусы/типы | camelCase-значения enum (строковые константы UPPER_SNAKE в данных) | Prisma enum `StudentStatus.ACTIVE` → `ACTIVE` |
| Индексы | `idx_<таблица>_<поля>` | `idx_student_lastName` |
| Уникальные | `uq_<таблица>_<поля>` | `uq_user_username` |
| CHECK | `ck_<таблица>_<условие>` | `ck_charge_amount_positive` |
| Частичные уникальные | `uq_<таблица>_<поля>_when_<условие>` | `uq_accommodation_student_when_active` |

---

## 6. Соглашения по типам данных

| Категория | Правило |
|---|---|
| **UUID** | `UUID` PK, генерация `gen_random_uuid()` (встроенный в PostgreSQL 13+) `[ТЗ §6, §7]`; на уровне приложения — `crypto.randomUUID()` (Prisma `@default(uuid())` не использовать как единственную гарантию — предпочтение DB default) `[ПРЕДПОЛОЖЕНИЕ]` |
| **Даты проживания/оплаты** | `DATE` (без времени): `checkInDate`, `checkOutDate`, `paymentDate`, `periodStart`, `periodEnd`, `validFrom`, `validTo`, `birthDate`, `adjustmentDate` |
| **Временные метки** | `TIMESTAMPTZ` (`createdAt`, `updatedAt`, `timestamp`, `closedAt`, `lastLoginAt`) |
| **Деньги** | `NUMERIC(12, 2)` — всегда ≥ 0 в `Charge`/`Payment`/`Tariff.amount`; знак операции задаётся типом `FinancialAdjustment`. Никаких `FLOAT`/`DOUBLE` `[ПРИНЯТО]` |
| **Валюта** | Одна валюта системы — RUB `[ПРЕДПОЛОЖЕНИЕ на основе примеров ТЗ §9.4; Q-FIN-08]` |
| **Статусы** | Prisma `enum` + ограничение на уровне типов; значения UPPER_SNAKE |
| **Текст** | `TEXT`; ограничения длины — валидация DTO + CHECK там, где критично |
| **JSON** | `JSONB` только для снимков значений AuditLog |

---

## 7. Перечень сущностей

| Сущность | Схема | Назначение |
|---|---|---|
| `Role` | public | Справочник ролей (ADMIN, COMMANDANT) `[ТЗ §5]` |
| `User` | public | Учётные записи сотрудников `[ТЗ §5]` |
| `Student` | public | Студент, ПДн, статус ACTIVE/ARCHIVED `[ТЗ §6]` |
| `StudentDocument` | public | Прикреплённые документы студента (файлы) `[ТЗ §6.1]` |
| `Dormitory` | public | Общежитие (корень иерархии) `[ТЗ §7]` `[ВОПРОС: Q-ROOM-02 — поля]` |
| `Building` | public | Корпус `[ТЗ §7.1]` |
| `Floor` | public | Этаж `[ТЗ §7.2]` |
| `Room` | public | Комната, вместимость, техническое состояние `[ТЗ §7.3–7.4]` |
| `RoomPhoto` | public | Фотографии комнат (файлы + метаданные) `[ТЗ §7.6]` |
| `Accommodation` | public | Заселение/выселение, история проживания `[ТЗ §8]` |
| `Tariff` | finance | Тариф с периодом действия, версионирование строками `[ТЗ §9.1]` |
| `Charge` | finance | Начисление (AUTO/MANUAL), снимок суммы `[ТЗ §9.2–9.3]` |
| `Payment` | finance | Платёж (в т.ч. частичный) `[ТЗ §9.4]` |
| `PaymentAllocation` | finance | Распределение платежа по начислениям `[ВОПРОС: Q-FIN-03 — модель]` |
| `FinancialAdjustment` | finance | Компенсирующие операции: корректировки, отмены, возвраты `[ТЗ §9.5]` |
| `FinancePeriod` | finance | Расчётный период (месяц), статус OPEN/CLOSED `[ТЗ §5.2 — «закрытые периоды»]` `[ВОПРОС: Q-FIN-01]` |
| `AuditLog` | public | Журнал действий, неизменяемый `[ТЗ §12]` |
| `Backup` | public | Метаданные резервных копий `[ТЗ §14]` |
| `Setting` | public | Системные настройки (политики) `[ПРИНЯТО: §9.2, §14 ТЗ]` |

---

## 8. Описание таблиц

> Поля: **Тип** · `nullable` · default · ограничения. Индексы и CHECK — в том числе.

### 8.1. Role (public)

Назначение: справочник ролей; две записи при инициализации `[ТЗ §5]`. Тонкие права (permission matrix) не моделируются — [ВОПРОС: Q-USER-03].

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **code** | TEXT | нет | — | UNIQUE (`uq_role_code`); CHECK `code IN ('ADMIN','COMMANDANT')` (`ck_role_code_values`) |
| **name** | TEXT | нет | — | Не пустое |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_role_code`.

### 8.2. User (public)

Назначение: учётные записи; хеш пароля; активность `[ТЗ §5]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **username** | TEXT | нет | — | UNIQUE (`uq_user_username`); длина 3–64 (validation) |
| **passwordHash** | TEXT | нет | — | bcryptjs-хеш (решено Q-TECH-01/R-D-11); никогда не отдаётся API |
| **fullName** | TEXT | да | NULL | Отображаемое имя |
| **roleId** | UUID | нет | — | **FK** → `Role.id` ON DELETE RESTRICT |
| **isActive** | BOOLEAN | нет | `true` | Деактивация вместо удаления |
| **tokenVersion** | INT | нет | `0` | Принудительный отзыв сессий (increment) `[ПРИНЯТО: Q-TECH-04/R-D-13]` |
| **lastLoginAt** | TIMESTAMPTZ | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_user_username`, `idx_user_roleId`.
Удаление: RESTRICT (нельзя удалить роль, на которую есть пользователи). Пользователь — не физически удаляется, а деактивируется (вопрос Q-USER-04).

### 8.3. Student (public)

Назначение: студент, ПДн, статус `[ТЗ §6]`. Не все поля обязательны `[ТЗ §6]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **lastName** | TEXT | нет | — | Не пустое; валидация ФИО (кириллица/дефисы) `[ТЗ §6]` |
| **firstName** | TEXT | нет | — | Не пустое |
| **middleName** | TEXT | да | NULL | Отчество (опц.) |
| **birthDate** | DATE | да | NULL | Не в будущем (CHECK `ck_student_birthDate_not_future`) |
| **gender** | TEXT (enum `Gender`) | да | NULL | `MALE`/`FEMALE` `[ВОПРОС: Q-STU-06 — допустимые значения]` |
| **phone** | TEXT | да | NULL | Формат РФ (валидация DTO); индекс для поиска |
| **registrationAddress** | TEXT | да | NULL | — |
| **educationalInstitution** | TEXT | да | NULL | Учебное заведение |
| **faculty** | TEXT | да | NULL | — |
| **specialty** | TEXT | да | NULL | — |
| **studentGroup** | TEXT | да | NULL | Группа (поле названо `studentGroup` во избежание конфликта) |
| **documentType** | TEXT | да | NULL | Тип документа `[ВОПРОС: Q-STU-07 — справочник]` |
| **documentNumber** | TEXT | да | NULL | Номер документа; **без** глобального UNIQUE `[ПРИНЯТО]` |
| **status** | enum `StudentStatus` | нет | `ACTIVE` | `ACTIVE` \| `ARCHIVED` |
| **note** | TEXT | да | NULL | Примечание |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `idx_student_lastName_firstName` (поиск), `idx_student_studentGroup`, `idx_student_phone`, `idx_student_documentNumber`, `idx_student_status`.
Уникальные: нет глобальных (допускается отсутствие документа; дубликаты ФИО возможны).
CHECK: `ck_student_birthDate_not_future`.
Физическое удаление: только при отсутствии зависимых исторических записей (`Accommodation`, `Charge`, `Payment`, `FinancialAdjustment`, `StudentDocument`, `AuditLog`) — см. §10.4 `[ТЗ §6.3]` `[ВОПРОС: Q-OPS-05 — сроки хранения]`.

### 8.4. StudentDocument (public)

Назначение: прикреплённые документы (файлы) `[ТЗ §6.1 «Просмотр прикреплённых документов»]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **studentId** | UUID | нет | — | **FK** → `Student.id` ON DELETE RESTRICT/CASCADE (см. §10.4) |
| **filePath** | TEXT | нет | — | **Относительный** путь от корня `storage/` `[ТЗ §7.6]` |
| **originalFileName** | TEXT | нет | — | Имя при загрузке |
| **mimeType** | TEXT | нет | — | Белый список типов `[ВОПРОС: Q-DOC-03]` |
| **sizeBytes** | BIGINT | нет | — | ≥ 0; лимит валидацией |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `idx_studentDocument_studentId`.
Удаление: RESTRICT (каскад при разрешённом физическом удалении студента).

### 8.5. Dormitory (public)

Назначение: корень иерархии Dormitory → Building → Floor → Room `[ТЗ §7]`.
**Поля в ТЗ не описаны** — ниже предлагаемый минимум `[ВОПРОС: Q-ROOM-02]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **name** | TEXT | нет | — | Не пустое, UNIQUE (`uq_dormitory_name`) |
| **address** | TEXT | да | NULL | — |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_dormitory_name`.

### 8.6. Building (public)

Назначение: корпус `[ТЗ §7.1]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **dormitoryId** | UUID | нет | — | **FK** → `Dormitory.id` ON DELETE RESTRICT |
| **name** | TEXT | нет | — | Название/номер корпуса; UNIQUE (`uq_building_dormitory_name`) по (dormitoryId, name) |
| **address** | TEXT | да | NULL | Адрес `[ТЗ §7.1]` |
| **status** | enum `BuildingStatus` | нет | `ACTIVE` | Значения `[ВОПРОС: Q-ROOM-03]` (`ACTIVE`/`INACTIVE` — предположение) |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

**Поле «Количество этажей» НЕ хранится** — выводится из количества записей `Floor` `[ПРИНЯТО D1-архитектуры: разрешение противоречия §7.1/§7.2; ВОПРОС: Q-ROOM-01]`.
Индексы: PK, `uq_building_dormitory_name`, `idx_building_dormitoryId`.

### 8.7. Floor (public)

Назначение: этаж `[ТЗ §7.2]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **buildingId** | UUID | нет | — | **FK** → `Building.id` ON DELETE RESTRICT |
| **floorNumber** | INT | нет | — | UNIQUE (`uq_floor_building_number`) по (buildingId, floorNumber); диапазон ≥ 1 (CHECK) |
| **name** | TEXT | да | NULL | Отображаемое название |
| **description** | TEXT | да | NULL | — |

Индексы: PK, `uq_floor_building_number`.

### 8.8. Room (public)

Назначение: комната; техническое состояние; вместимость `[ТЗ §7.3–7.4]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **floorId** | UUID | нет | — | **FK** → `Floor.id` ON DELETE RESTRICT |
| **number** | TEXT | нет | — | UNIQUE (`uq_room_floor_number`) по (floorId, number) |
| **capacity** | INT | нет | — | CHECK `capacity >= 1` (`ck_room_capacity_positive`) |
| **roomType** | TEXT | да | NULL | Тип комнаты; значения `[ВОПРОС: Q-ROOM-05]` |
| **condition** | enum `RoomCondition` | нет | `AVAILABLE` | `AVAILABLE` \| `MAINTENANCE` \| `CLOSED` — **техническое** состояние `[ПРИНЯТО D1; ТЗ §7.4]` |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

**Занятость (`AVAILABLE`/`PARTIALLY_OCCUPIED`/`FULL`) НЕ хранится** — вычисляется по активным `Accommodation` `[ТЗ §7.4]`.
Индексы: PK, `uq_room_floor_number`, `idx_room_floorId`, `idx_room_condition`.
CHECK: `ck_room_capacity_positive`.

### 8.9. RoomPhoto (public)

Назначение: фотографии комнат; относительные пути + метаданные `[ТЗ §7.6]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **roomId** | UUID | нет | — | **FK** → `Room.id` ON DELETE RESTRICT |
| **filePath** | TEXT | нет | — | Относительный путь; UNIQUE (`uq_roomPhoto_filePath`) |
| **originalFileName** | TEXT | да | NULL | — |
| **mimeType** | TEXT | нет | — | `image/png`, `image/jpeg`, `image/webp` `[ВОПРОС: Q-DOC-03]` |
| **sizeBytes** | BIGINT | нет | — | Лимит — Q-DOC-03 |
| **isMain** | BOOLEAN | нет | `false` | Одна главная на комнату |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_roomPhoto_filePath`, `idx_roomPhoto_roomId`.
Частичный UNIQUE: `uq_roomPhoto_main_when_main ON RoomPhoto(roomId) WHERE isMain = true`.
Удаление файла ФС и записи — в одной операции Backend (§21 API).

### 8.10. Accommodation (public)

Назначение: заселение/выселение, история проживания `[ТЗ §8]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **studentId** | UUID | нет | — | **FK** → `Student.id` ON DELETE RESTRICT |
| **roomId** | UUID | нет | — | **FK** → `Room.id` ON DELETE RESTRICT |
| **checkInDate** | DATE | нет | — | Не NULL; валидация «корректна ли дата» `[ТЗ §8.1]` |
| **checkOutDate** | DATE | да | NULL | NULL = активно; при заполнении ≥ checkInDate (`ck_accommodation_dates_order`) |
| **status** | enum `AccommodationStatus` | нет | `ACTIVE` | `ACTIVE` \| `COMPLETED` `[ПРЕДПОЛОЖЕНИЕ; ВОПРОС: Q-ACC-04]` |
| **createdBy** | UUID | нет | — | **FK** → `User.id` ON DELETE RESTRICT |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы:
- PK;
- **Частичный UNIQUE:** `uq_accommodation_student_when_active ON Accommodation(studentId) WHERE status = 'ACTIVE'` — запрет двойного активного заселения `[ТЗ §8.4]`;
- `idx_accommodation_roomId_status`;
- `idx_accommodation_studentId`;
- `idx_accommodation_checkInDate`, `idx_accommodation_checkOutDate`.

CHECK: `ck_accommodation_dates_order` — `checkOutDate IS NULL OR checkOutDate >= checkInDate`.
Физическое удаление записей не предусмотрено (история) `[ТЗ §8.2]`.

### 8.11. Tariff (finance)

Назначение: тариф; история изменений — версионированием строк (новая запись вместо перезаписи) `[ТЗ §9.1]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **name** | TEXT | нет | — | Не пустое |
| **amount** | NUMERIC(12,2) | нет | — | CHECK `amount > 0` (`ck_tariff_amount_positive`) |
| **periodType** | enum `TariffPeriodType` | нет | `MONTHLY` | Значения `[ВОПРОС: Q-FIN-06]`; `MONTHLY` — предположение |
| **validFrom** | DATE | нет | — | Дата начала действия |
| **validTo** | DATE | да | NULL | NULL = бессрочно; `validTo > validFrom` (`ck_tariff_validity_order`) |
| **status** | enum `TariffStatus` | нет | `ACTIVE` | `ACTIVE` \| `INACTIVE` |
| **description** | TEXT | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `idx_tariff_status_validFrom`, `idx_tariff_validFrom_validTo`.
Правило: изменение «текущего» тарифа = закрытие `validTo` у старой версии + создание новой записи; **начисления не переписываются** (хранят `tariffId` + снимок `amount`) `[ТЗ §9.1]`.
Индивидуальный тариф на студента — не моделируется до согласования `[ВОПРОС: Q-FIN-04]`.

### 8.12. Charge (finance)

Назначение: начисление за проживание (авто) или индивидуальное (ручное) `[ТЗ §9.2–9.3]`.
Поля в ТЗ не раскрыты — проект ниже `[ПРЕДПОЛОЖЕНИЕ, согласуется с Q-FIN-02]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **studentId** | UUID | нет | — | **FK** → `Student.id` ON DELETE RESTRICT |
| **tariffId** | UUID | да | NULL | **FK** → `Tariff.id` ON DELETE RESTRICT; NULL только для MANUAL без тарифа |
| **type** | enum `ChargeType` | нет | — | `AUTO` \| `MANUAL` |
| **periodStart** | DATE | нет | — | Начало периода |
| **periodEnd** | DATE | нет | — | ≥ periodStart (`ck_charge_period_order`) |
| **amount** | NUMERIC(12,2) | нет | — | Снимок суммы; CHECK `amount > 0` |
| **reason** | TEXT | да | NULL | Обязателен для MANUAL (validation/ CHECK-эмуляция на уровне сервиса) |
| **createdBy** | UUID | да | NULL | NULL для системного AUTO; иначе FK → `User.id` |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы:
- PK;
- **Частичный UNIQUE:** `uq_charge_student_period_when_auto ON Charge(studentId, periodStart, periodEnd) WHERE type = 'AUTO'` — идемпотентность авто-начисления `[ТЗ §9.2 п.7]`;
- `idx_charge_studentId_periodStart`;
- `idx_charge_periodStart_periodEnd`;
- `idx_charge_type`.

Уникальность MANUAL за тот же период **не** ограничивается `[ПРИНЯТО; Q-FIN-09]`.
Неизменяемость: UPDATE/DELETE через API отсутствуют; корректировки — `FinancialAdjustment` `[ТЗ §9.5]`.

### 8.13. Payment (finance)

Назначение: платёж, в т.ч. частичный `[ТЗ §9.4]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **studentId** | UUID | нет | — | **FK** → `Student.id` ON DELETE RESTRICT |
| **amount** | NUMERIC(12,2) | нет | — | CHECK `amount > 0` (`ck_payment_amount_positive`) |
| **paymentDate** | DATE | нет | — | Дата оплаты |
| **paymentMethod** | enum `PaymentMethod` | нет | — | Значения `[ВОПРОС: Q-FIN-05]` (`CASH`, `BANK_TRANSFER` — предположение) |
| **relatedPeriodStart** | DATE | да | NULL | Информационная привязка к периоду `[ТЗ §9.4 «Related period»]` |
| **description** | TEXT | да | NULL | — |
| **status** | enum `PaymentStatus` | нет | `POSTED` | `POSTED` \| `REVERSED` — `REVERSED` ставится только в транзакции компенсации `[ПРИНЯТО]` |
| **createdBy** | UUID | нет | — | **FK** → `User.id` ON DELETE RESTRICT |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `idx_payment_studentId_paymentDate`, `idx_payment_paymentDate`, `idx_payment_status`.
Физическое удаление — нет; отмена — через `FinancialAdjustment` + смена `status = REVERSED` в одной транзакции `[ТЗ §9.5]`.

### 8.14. PaymentAllocation (finance)

Назначение: распределение суммы платежа по конкретным начислениям; поддержка частичной оплаты и исправления привязки `[ТЗ §9.4–9.5]`.
**Сущность не названа в ТЗ** — проект модели `[ВОПРОС: Q-FIN-03]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **paymentId** | UUID | нет | — | **FK** → `Payment.id` ON DELETE RESTRICT |
| **chargeId** | UUID | нет | — | **FK** → `Charge.id` ON DELETE RESTRICT |
| **amount** | NUMERIC(12,2) | нет | — | CHECK `amount > 0` |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_paymentAllocation_payment_charge` (paymentId, chargeId), `idx_paymentAllocation_chargeId`.
Инвариант: `SUM(allocations по payment) ≤ payment.amount` (проверка в сервисе/триггере — §16).
Альтернатива без этой таблицы — см. Q-FIN-03 (расчёт «по периоду» без аллокации).

### 8.15. FinancialAdjustment (finance)

Назначение: компенсирующие записи: корректировка начисления, отмена платежа, возврат, списание `[ТЗ §9.5]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **studentId** | UUID | нет | — | **FK** → `Student.id` ON DELETE RESTRICT |
| **type** | enum `AdjustmentType` | нет | — | См. §11.3 `[ВОПРОС: Q-FIN-10 — финальный набор]` |
| **amount** | NUMERIC(12,2) | нет | — | Всегда положительная; направление задаёт тип (`ck_adjustment_amount_positive`) |
| **chargeId** | UUID | да | NULL | **FK** → `Charge.id` ON DELETE RESTRICT; для `CHARGE_CORRECTION` |
| **paymentId** | UUID | да | NULL | **FK** → `Payment.id` ON DELETE RESTRICT; для отмен/возвратов |
| **reason** | TEXT | нет | — | Обязательная причина `[ТЗ §9.3–9.5]` |
| **adjustmentDate** | DATE | нет | — | Дата операции |
| **createdBy** | UUID | нет | — | **FK** → `User.id` ON DELETE RESTRICT |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `idx_adjustment_studentId_createdAt`, `idx_adjustment_chargeId`, `idx_adjustment_paymentId`, `idx_adjustment_type`.
Неизменяемость: без UPDATE/DELETE API.

### 8.16. FinancePeriod (finance)

Назначение: расчётный период; признак закрытия `[ТЗ §5.2 «закрытых финансовых периодов»]`.
**Вывод из требования** `[ВОПРОС: Q-FIN-01 — нужна ли сущность и правила закрытия]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **year** | INT | нет | — | UNIQUE (`uq_financePeriod_year_month`) по (year, month) |
| **month** | INT | нет | — | CHECK `month BETWEEN 1 AND 12` |
| **status** | enum `FinancePeriodStatus` | нет | `OPEN` | `OPEN` \| `CLOSED` |
| **closedBy** | UUID | да | NULL | FK → `User.id` |
| **closedAt** | TIMESTAMPTZ | да | NULL | — |
| **createdAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK, `uq_financePeriod_year_month`, `idx_financePeriod_status`.

### 8.17. AuditLog (public)

Назначение: журнал действий; без изменения/удаления через API `[ТЗ §12]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **userId** | UUID | да | NULL | FK → `User.id` ON DELETE SET NULL; NULL = системная операция |
| **action** | TEXT | нет | — | Код действия, напр. `STUDENT_CREATE`, `PAYMENT_REGISTER` `[ПРИНЯТО: перечень §12 ТЗ]` |
| **entityType** | TEXT | нет | — | `Student`, `Room`, `Charge`… |
| **entityId** | UUID | да | NULL | — |
| **timestamp** | TIMESTAMPTZ | нет | `now()` | — |
| **previousValues** | JSONB | да | NULL | Без паролей/секретов/избыточных ПДн `[ТЗ §12]` |
| **newValues** | JSONB | да | NULL | То же |
| **description** | TEXT | да | NULL | Человекочитаемое описание |

Индексы: PK, `idx_audit_timestamp`, `idx_audit_entityType_entityId`, `idx_audit_userId`, `idx_audit_action`.
Правила: INSERT только Backend-интерцептором; UPDATE/DELETE на уровне БД — ограничить (права роли приложения; предположение на Этапе 9).

### 8.18. Backup (public)

Назначение: метаданные резервных копий `[ТЗ §14]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **id** | UUID | нет | `gen_random_uuid()` | **PK** |
| **type** | enum `BackupType` | нет | `MANUAL` | `MANUAL` \| `AUTO` |
| **status** | enum `BackupStatus` | нет | `RUNNING` | `RUNNING` \| `COMPLETED` \| `FAILED` |
| **filePath** | TEXT | да | NULL | Относительный путь к каталогу копии; заполняется при COMPLETED |
| **fileSizeBytes** | BIGINT | да | NULL | ≥ 0 |
| **errorMessage** | TEXT | да | NULL | При FAILED |
| **createdBy** | UUID | да | NULL | FK → `User.id` (для AUTO — NULL) |
| **startedAt** | TIMESTAMPTZ | нет | `now()` | — |
| **finishedAt** | TIMESTAMPTZ | да | NULL | — |

Индексы: PK, `idx_backup_startedAt`, `idx_backup_status`.
Автоматическое удаление копий — **не реализуется** без политики `[ТЗ §14; Q-BKP-02]`.

### 8.19. Setting (public)

Назначение: системные настройки, читаемые Backend (политика неполного месяца, расписание бэкапов и т.п.) `[ТЗ §9.2, §14]`.

| Поле | Тип | Null | Default | Ограничения |
|---|---|---|---|---|
| **key** | TEXT | нет | — | **PK** (строковый ключ) |
| **value** | JSONB | нет | — | — |
| **description** | TEXT | да | NULL | — |
| **updatedBy** | UUID | да | NULL | FK → `User.id` |
| **updatedAt** | TIMESTAMPTZ | нет | `now()` | — |

Индексы: PK.
Ключи настроек (предположения, согласуются): `finance.partialMonthPolicy` (Q-FIN-02), `backup.schedule` (Q-BKP-01), `backup.retention` (Q-BKP-02).

---

## 9. Связи между сущностями

### 9.1. Типы связей и правила удаления

| Связь | Кардинальность | DELETE | UPDATE FK |
|---|---|---|---|
| Role → User | 1 : N | RESTRICT | — |
| User → AuditLog.userId | 1 : N | SET NULL | — |
| User → Accommodation.createdBy / Charge.createdBy / Payment.createdBy / FinancialAdjustment.createdBy / Backup.createdBy / Setting.updatedBy | 1 : N | RESTRICT (SET NULL для Setting/Backup) | — |
| Student → StudentDocument | 1 : N | RESTRICT | — |
| Student → Accommodation | 1 : N | RESTRICT | — |
| Student → Charge / Payment / FinancialAdjustment | 1 : N | RESTRICT | — |
| Dormitory → Building | 1 : N | RESTRICT | — |
| Building → Floor | 1 : N | RESTRICT | — |
| Floor → Room | 1 : N | RESTRICT | — |
| Room → RoomPhoto | 1 : N | RESTRICT | — |
| Room → Accommodation | 1 : N | RESTRICT | — |
| User → Accommodation (student) | N : 1 | RESTRICT | — |
| Tariff → Charge | 1 : N | RESTRICT | — |
| Charge → PaymentAllocation | 1 : N | RESTRICT | — |
| Payment → PaymentAllocation | 1 : N | RESTRICT | — |
| Charge/FinancialAdjustment | N : 1 (opt) | RESTRICT | — |
| Payment/FinancialAdjustment | N : 1 (opt) | RESTRICT | — |

> «RESTRICT» означает: системное удаление родителя запрещено, пока есть дети; UI предлагает архив/деактивацию. Физическое удаление студента с каскадом — только по правилам §10.4.

### 9.2. Mermaid ER-диаграмма

```mermaid
erDiagram
    Role ||--o{ User : has
    User ||--o{ Accommodation : "createdBy"
    User ||--o{ AuditLog : "performs"
    User ||--o{ Payment : "createdBy"
    User ||--o{ Charge : "createdBy"
    User ||--o{ FinancialAdjustment : "createdBy"
    User ||--o{ Backup : "createdBy"

    Student ||--o{ StudentDocument : has
    Student ||--o{ Accommodation : has
    Student ||--o{ Charge : billed
    Student ||--o{ Payment : pays
    Student ||--o{ FinancialAdjustment : adjusted

    Dormitory ||--o{ Building : contains
    Building ||--o{ Floor : has
    Floor ||--o{ Room : has
    Room ||--o{ RoomPhoto : photos
    Room ||--o{ Accommodation : hosts

    Tariff ||--o{ Charge : defines
    Charge ||--o{ PaymentAllocation : allocated
    Payment ||--o{ PaymentAllocation : allocated
    Charge ||--o{ FinancialAdjustment : corrected
    Payment ||--o{ FinancialAdjustment : reversed

    User {
        uuid id PK
        text username UK
        text passwordHash
        uuid roleId FK
        bool isActive
    }
    Role {
        uuid id PK
        text code UK
        text name
    }
    Student {
        uuid id PK
        text lastName
        text firstName
        text status "ACTIVE|ARCHIVED"
    }
    StudentDocument {
        uuid id PK
        uuid studentId FK
        text filePath
    }
    Dormitory {
        uuid id PK
        text name UK
        text address
    }
    Building {
        uuid id PK
        uuid dormitoryId FK
        text name
        text status
    }
    Floor {
        uuid id PK
        uuid buildingId FK
        int floorNumber
    }
    Room {
        uuid id PK
        uuid floorId FK
        text number
        int capacity
        text condition "AVAILABLE|MAINTENANCE|CLOSED"
    }
    RoomPhoto {
        uuid id PK
        uuid roomId FK
        text filePath
        bool isMain
    }
    Accommodation {
        uuid id PK
        uuid studentId FK
        uuid roomId FK
        date checkInDate
        date checkOutDate "nullable"
        text status "ACTIVE|COMPLETED"
    }
    Tariff {
        uuid id PK
        text name
        numeric amount
        date validFrom
        date validTo "nullable"
    }
    Charge {
        uuid id PK
        uuid studentId FK
        uuid tariffId "nullable FK"
        text type "AUTO|MANUAL"
        date periodStart
        date periodEnd
        numeric amount
    }
    Payment {
        uuid id PK
        uuid studentId FK
        numeric amount
        date paymentDate
        text status "POSTED|REVERSED"
    }
    PaymentAllocation {
        uuid id PK
        uuid paymentId FK
        uuid chargeId FK
        numeric amount
    }
    FinancialAdjustment {
        uuid id PK
        uuid studentId FK
        text type
        numeric amount
        uuid chargeId "nullable FK"
        uuid paymentId "nullable FK"
        text reason
    }
    FinancePeriod {
        uuid id PK
        int year
        int month
        text status "OPEN|CLOSED"
    }
    AuditLog {
        uuid id PK
        uuid userId "nullable FK"
        text action
        text entityType
        jsonb newValues
    }
    Backup {
        uuid id PK
        text type
        text status
        text filePath "nullable"
    }
    Setting {
        text key PK
        jsonb value
    }
```

---

## 10. Правила целостности данных

### 10.1. Запрет нескольких активных заселений одного студента

- **Уровень БД:** частичный уникальный индекс `uq_accommodation_student_when_active` (§8.10).
- **Уровень сервиса:** проверка перед вставкой; при нарушении — HTTP 409 `CONFLICT` (см. API §18.1).
- **Сценарий теста:** «Нельзя заселить одного студента одновременно в две комнаты» `[ТЗ §18]`.

### 10.2. Контроль вместимости комнат

- Занятость = `COUNT(Accommodation WHERE roomId = X AND status = 'ACTIVE')`.
- Условие заселения: `condition ≠ MAINTENANCE ∧ condition ≠ CLOSED ∧ count < capacity`.
- **Защита от конкурентов:** в транзакции заселения — `SELECT … FROM "Room" WHERE id = $1 FOR UPDATE` + повторный подсчёт; либо сериализация через блокировку строки комнаты (§16) `[ТЗ §8.4]`.
- Статус `AVAILABLE/PARTIALLY_OCCUPIED/FULL` — вычисляемое представление, не поле таблицы.

### 10.3. Ограничения для архивных студентов

- `status = ARCHIVED`: запрет новых `Accommodation` (сервисная проверка; опционально триггер), запрет ручных начислений/платежей (сервисная проверка) `[ПРЕДПОЛОЖЕНИЕ: точный набор — Q-STU-08]`.
- История и финансы — без изменений `[ТЗ §6.3]`.

### 10.4. Сохранение истории проживания и физическое удаление

- `Accommodation`, `Charge`, `Payment`, `FinancialAdjustment`, `AuditLog` — **не удаляются** при архивировании `[ТЗ §1.1.14, §6.3]`.
- Физическое удаление `Student` допустимо, только если нет связанных записей: Accommodation, Charge, Payment, FinancialAdjustment, StudentDocument, AuditLog (entityId), и нет запрета хранения (Q-OPS-05) `[ТЗ §6.3]`. Иначе — отказ `409 CONFLICT` с перечнем блокирующих записей.
- Рекомендация UI: архив вместо удаления.

### 10.5. Защита финансовых записей

- `Charge`, `Payment`, `PaymentAllocation`, `FinancialAdjustment`: **нет** API UPDATE/DELETE (кроме смены `Payment.status` строго в транзакции компенсации §8.13).
- Любое исправление — новая запись `FinancialAdjustment` с причиной и `createdBy` `[ТЗ §9.5]`.
- AuditLog фиксирует каждую финансовую операцию `[ТЗ §12]`.

### 10.6. Предотвращение дублирования начислений

- Частичный UNIQUE `uq_charge_student_period_when_auto` (§8.12).
- Генерация за период — одной транзакцией; при повторном вызове — либо идемпотентный ответ (уже созданные), либо 409 (см. API §18.4, §19).
- Тест: «Нельзя повторно начислить оплату за один период» `[ТЗ §18]`.

### 10.7. Прочие инварианты

- `Room.capacity ≥ 1`; `checkOutDate ≥ checkInDate`; `Tariff.validTo > validFrom`; суммы `> 0`.
- `SUM(allocations) ≤ payment.amount` — проверка сервиса в транзакции `[ПРЕДПОЛОЖЕНИЕ]`.
- `Building` принадлежит `Dormitory` и т.д. по FK.
- Уникальность номера комнаты внутри этажа, номера этажа внутри корпуса.

---

## 11. Финансовая модель

### 11.1. Начисления (Charge)

- **AUTO:** алгоритм `[ТЗ §9.2]`: период → студенты с активным проживанием в периоде → применимый тариф → сумма → запись Charge (+ `periodStart/periodEnd`) → защита от повтора.
- **MANUAL:** студент, период, сумма, причина, `createdBy`; журналируется `[ТЗ §9.3]`.
- Снимок `amount` фиксируется в Charge; изменение тарифа не влияет на прошлые начисления `[ТЗ §9.1]`.
- Политика неполного месяца (пропорция) — **не реализуется до согласования** `[ТЗ §9.2; Q-FIN-02]`; хранится в `Setting` после решения.

### 11.2. Платежи (Payment) и частичная оплата

- Платёж фиксирует сумму и дату; частичная оплата — обычный платёж на меньшую сумму `[ТЗ §9.4]`.
- **Модель распределения (вариант, Q-FIN-03):** при регистрации платежа Backend аллоцирует сумму по открытым начислениям (FIFO по `periodStart`) в `PaymentAllocation` в одной транзакции; остаток начисления = `charge.amount − Σ allocations`.
- Пример ТЗ: начислено 3000, оплачено 2000 → остаток 1000 — обеспечивается аллокацией.
- Задолженность **не** хранится — вычисляется (§11.5).

### 11.3. Корректировки, возвраты, отмены (FinancialAdjustment)

| Тип (предложение) | Направление влияния на долг | Ссылки | Основание |
|---|---|---|---|
| `CHARGE_CORRECTION` | Уменьшает долг (сторно начисления) — сумма > 0 вычитается | chargeId обязателен | ТЗ §9.5 «ручная корректировка» |
| `PAYMENT_CANCELLATION` | Увеличивает долг (отмена ошибочного платежа) | paymentId обязателен; payment.status→REVERSED | ТЗ §9.5 «отмена ошибочного платежа» |
| `REFUND` | Увеличивает долг (возврат средств) | paymentId опц. | ТЗ §9.5 «возврат средств» |
| `WRITE_OFF` | Уменьшает долг (списание) | chargeId опц. | ТЗ §9.5 (предположение) |
| `PAYMENT_REALLOCATION` | Не меняет общий долг; перенос аллокации | paymentId | ТЗ §9.5 «исправление ошибочной привязки» |

Набор типов и семантика — `[ВОПРОС: Q-FIN-10]`. Все операции — компенсирующими записями, без удаления `[ТЗ §9.5]`.

### 11.4. Расчёт задолженности

```
Долг студента = Σ(Charge.amount)
              − Σ(Payment.amount WHERE status = 'POSTED')
              + Σ(Adjustment.amount, типы увеличивающие долг)
              − Σ(Adjustment.amount, типы уменьшающие долг)
```

- По всему периоду или за интервал (для отчётов — фильтры по датам начислений/платежей) `[ПРЕДПОЛОЖЕНИЕ: детали окон — Q-FIN-11]`.
- Долг по конкретному начислению: `charge.amount − Σ PaymentAllocation.amount по chargeId − Σ CHARGE_CORRECTION`.
- Все расчёты — **только** на Backend `[ТЗ §9.6]`.

### 11.5. Связь начислений с тарифами и периодами

- `Charge.tariffId` + `Charge.periodStart/periodEnd`.
- Тариф применяется по дате: для периода выбирается тариф с `validFrom ≤ periodStart` (и `validTo` покрывает или NULL) `[ПРЕДПОЛОЖЕНИЕ: точный алгоритм выбора — Q-FIN-04]`.
- `FinancePeriod` — календарный месяц (year, month); статус OPEN/CLOSED; правила закрытия — Q-FIN-01.

### 11.6. Идемпотентность автоматического начисления

1. Клиент/планировщик вызывает генерацию за `(year, month)`.
2. Backend в одной транзакции: для каждого подходящего студента — `INSERT … ON CONFLICT DO NOTHING` (partial unique) либо предварительная проверка существующих.
3. Повторный вызов возвращает уже созданные записи (идемпотентный ответ) без дублей `[ТЗ §9.2 п.7]`.
4. `Idempotency-Key` на уровне API — дополнительно для ручных финансовых POST (API §19).

---

## 12. История изменений и AuditLog

- Каждая мутация из перечня `[ТЗ §12]`: STUDENT_CREATE/UPDATE/ARCHIVE/RESTORE, ACCOMMODATION_CHECK_IN/OUT/RELOCATE, ROOM_CREATE/UPDATE, CHARGE_CREATE/AUTO_GENERATE, PAYMENT_REGISTER/CANCEL, ADJUSTMENT_CREATE, TARIFF_CREATE/UPDATE, USER_*, BACKUP_*, SETTINGS_UPDATE, BUILDING_*/FLOOR_*.
- Запись: `userId`, `action`, `entityType`, `entityId`, `timestamp`, `previousValues` (до), `newValues` (после), `description`.
- Запрет паролей, секретов и избыточных ПДн в значениях `[ТЗ §12]`: интерцептор применяет deny-list полей (`passwordHash`, `tokenVersion`…).
- API: только чтение (ADMIN) — без POST/PATCH/DELETE `[ПРИНЯТО]`.

---

## 13. Индексация и производительность

| Индекс | Зачем |
|---|---|
| `uq_accommodation_student_when_active` | Целостность + быстрая проверка активного заселения |
| `uq_charge_student_period_when_auto` | Идемпотентность генерации |
| `idx_accommodation_roomId_status` | Занятость комнаты, подсчёт |
| `idx_student_lastName_firstName`, `studentGroup`, `phone`, `documentNumber` | Поиск `[ТЗ §6.2]` |
| `idx_charge_periodStart_periodEnd`, `idx_payment_paymentDate` | Финансовые отчёты за период |
| `idx_audit_timestamp`, `idx_audit_entityType_entityId` | Журнал, история сущности |
| `idx_room_condition` | Фильтр свободных/ремонтных комнат |

Прочее:
- Пагинация всегда (`LIMIT/OFFSET` или keyset — предположение OFFSET для v1).
- Агрегаты Dashboard — SQL-представления/один запрос; при росте данных — материализация (не требуется для v1).
- Объём данных общежития (тысячи студентов) не требует шардирования.

---

## 14. Миграции Prisma

### 14.1. Принципы организации

- Один репозиторий миграций `prisma/migrations`; каждое изменение — `prisma migrate dev --name <descriptive>`.
- Миграции — воспроизводимые, без ручного SQL в проде; «сырой» SQL допустим **внутри** миграции (частичные индексы, CHECK).
- Структура меняется только через миграцию `[ТЗ §1.1.7]`.

### 14.2. Порядок применения

1. Этап 2 — базовая схема (все таблицы).
2. Далее — инкрементально по этапам (добавление колонок/таблиц).
3. На CI/локально: `prisma migrate deploy` перед запуском Backend.

### 14.3. Работа с изменениями схемы

- Логика миграции (перенос данных) — отдельные шаги в миграции.
- Обратимость: для destructive-изменений — backup перед применением (включено в процедуру Этапа 9+).
- Разогрев: сначала `migrate dev` в разработке, затем проверка на чистой БД.

### 14.4. Проверка multiSchema

- На **Этапе 1** (предположение): пробный `schema.prisma` с двумя схемами + `migrate dev` на локальной PostgreSQL 18 → подтверждение работоспособности Prisma-версии `[ПРЕДПОЛОЖЕНИЕ]`.
- Риск: если версия Prisma не поддерживает — зафиксировать версию/настройку до Этапа 2 (см. R3 в `ARCHITECTURE.md`).

---

## 15. Примеры Prisma-моделей (ключевые сущности)

> Фрагменты иллюстрируют соглашения; полная схема создаётся на Этапе 2.

```prisma
// prisma/schema.prisma (фрагмент)
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
  schemas  = ["public", "finance"]
}

generator client {
  provider = "prisma-client-js"
}

enum StudentStatus {
  ACTIVE
  ARCHIVED
}

enum RoomCondition {
  AVAILABLE
  MAINTENANCE
  CLOSED
}

enum AccommodationStatus {
  ACTIVE
  COMPLETED
}

enum ChargeType {
  AUTO
  MANUAL
}

enum PaymentStatus {
  POSTED
  REVERSED
}

model Student {
  id                   String        @id @default(uuid()) @db.Uuid
  lastName             String
  firstName            String
  middleName           String?
  birthDate            DateTime?     @db.Date
  gender               Gender?
  phone                String?
  registrationAddress  String?
  educationalInstitution String?
  faculty              String?
  specialty            String?
  studentGroup         String?
  documentType         String?
  documentNumber       String?
  status               StudentStatus @default(ACTIVE)
  note                 String?
  createdAt            DateTime      @default(now())
  updatedAt            DateTime      @updatedAt
  documents            StudentDocument[]
  accommodations       Accommodation[]
  charges              Charge[]
  payments             Payment[]
  adjustments          FinancialAdjustment[]

  @@index([lastName, firstName])
  @@index([studentGroup])
  @@index([phone])
  @@index([status])
  @@schema("public")
}

model Accommodation {
  id           String              @id @default(uuid()) @db.Uuid
  studentId    String              @db.Uuid
  roomId       String              @db.Uuid
  checkInDate  DateTime            @db.Date
  checkOutDate DateTime?           @db.Date
  status       AccommodationStatus @default(ACTIVE)
  createdBy    String              @db.Uuid
  createdAt    DateTime            @default(now())
  updatedAt    DateTime            @updatedAt
  student      Student             @relation(fields: [studentId], references: [id])
  room         Room                @relation(fields: [roomId], references: [id])
  creator      User                @relation("AccommodationCreator", fields: [createdBy], references: [id])

  @@unique([studentId], name: "uq_accommodation_student_when_active") // применить частичный индекс в миграции SQL
  @@index([roomId, status])
  @@schema("public")
}

model Charge {
  id          String     @id @default(uuid()) @db.Uuid
  studentId   String     @db.Uuid
  tariffId    String?    @db.Uuid
  type        ChargeType
  periodStart DateTime   @db.Date
  periodEnd   DateTime   @db.Date
  amount      Decimal    @db.Decimal(12, 2)
  reason      String?
  createdBy   String?    @db.Uuid
  createdAt   DateTime   @default(now())
  student     Student    @relation(fields: [studentId], references: [id])
  tariff      Tariff?    @relation(fields: [tariffId], references: [id])
  allocations PaymentAllocation[]
  adjustments FinancialAdjustment[]

  @@index([studentId, periodStart])
  @@index([periodStart, periodEnd])
  @@schema("finance")
}

model Payment {
  id                 String        @id @default(uuid()) @db.Uuid
  studentId          String        @db.Uuid
  amount             Decimal       @db.Decimal(12, 2)
  paymentDate        DateTime      @db.Date
  paymentMethod      PaymentMethod
  relatedPeriodStart DateTime?     @db.Date
  description        String?
  status             PaymentStatus @default(POSTED)
  createdBy          String        @db.Uuid
  createdAt          DateTime      @default(now())
  updatedAt          DateTime      @updatedAt
  student            Student       @relation(fields: [studentId], references: [id])
  creator            User          @relation(fields: [createdBy], references: [id])
  allocations        PaymentAllocation[]
  adjustments        FinancialAdjustment[]

  @@index([studentId, paymentDate])
  @@index([paymentDate])
  @@schema("finance")
}
```

> **Примечание:** частичный уникальный индекс (§8.10, §8.12) Prisma-моделью полностью не выражается — добавляется SQL-шагом в миграции; в комментарии к модели фиксируется обязательство.

---

## 16. Необходимые транзакции и защита от конкурентных операций

| Операция | Транзакция | Блокировки / контроль |
|---|---|---|
| Заселение | Проверки (студент, статус, комната, condition) → `FOR UPDATE` строки Room → повторный `COUNT` активных → INSERT Accommodation → при необходимости UPDATE Room (нет — condition не трогаем) | Уникальный индекс — последний рубеж от двойного заселения |
| Выселение | UPDATE Accommodation (status, checkOutDate) | Проверка, что запись ACTIVE |
| Переселение | Одна транзакция: выселение (старая запись) + заселение (новая) `[ТЗ §8.3]` | `FOR UPDATE` обеих комнат + строка студента (проверка активного) |
| Регистрация платежа + аллокация | INSERT Payment → аллокация FIFO по Charge → INSERT PaymentAllocation × N → (опц.) UPDATE Charge-статусов не требуется | `FOR UPDATE` по строкам Charge периода; `Idempotency-Key` |
| Генерация начислений | SELECT студентов → INSERT Charge (ON CONFLICT DO NOTHING) | Частичный UNIQUE; один вызов на период |
| Финансовая корректировка | INSERT FinancialAdjustment (+ UPDATE Payment.status при отмене) | Тот же `Idempotency-Key` |
| Закрытие FinancePeriod | UPDATE FinancePeriod status → CLOSED | `FOR UPDATE` строки периода |
| Архив/восстановление студента | UPDATE Student.status + AuditLog | Проверка активных заселений для архивации (см. Q-STU-08) |
| Restore из бэкапа | Вне обычных транзакций: maintenance → restore → restart | Блокировка записи API (см. API §18.9) |

Конкурентные запросы двух пользователей (две кассы): сериализация через блокировки строк; тесты §18 ТЗ («Превышение вместимости не допускается даже при одновременных операциях», «Сбой приложения не приводит к частично выполненным финансовым операциям»).

---

## 17. Правила резервного копирования и восстановления

### 17.1. Состав копии `[ТЗ §14]`

1. `pg_dump` БД `dormitory_db` (полный дамп).
2. Каталоги `storage/room-photos`, `storage/student-documents`.
3. `manifest.json`: версия схемы, время, размеры, версия приложения — **без** секретов.

### 17.2. Создание

- Ручное: ADMIN → `POST /api/v1/backups` → статус RUNNING → проверка (дамп существует, размер > порога, опц. `pg_restore --list`) → COMPLETED / FAILED.
- Автоматическое: после Q-BKP-01 (расписание) — тот же код, `type = AUTO`.

### 17.3. Восстановление

1. Блокировка мутаций (maintenance-флаг в Setting).
2. Остановка Backend (Electron).
3. `pg_restore` (или замена файлов storage).
4. Запуск Backend, снятие maintenance.
5. Верификация (health, контрольные сущности).
- Подробности — API §18.9; риски — R5 в `ARCHITECTURE.md`.

### 17.4. Политика хранения

- Автоудаление копий **запрещено** до утверждения политики `[ТЗ §14; Q-BKP-02]`.

### 17.5. Обновление приложения

- Данные (`%LOCALAPPDATA%\DormitoryManagement`, PostgreSQL, storage) не должны затираться установщиком/обновлением `[ТЗ §14, Этап 10; Q-OPS-04/R-D-16]`.

---

## 18. Вопросы, требующие согласования с пользователем

Полные формулировки, варианты и последствия — `OPEN_QUESTIONS.md`. Касательно БД:

| ID | Вопрос | Влияние на схему |
|---|---|---|
| Q-FIN-01 | Сущность FinancePeriod и правила закрытия | Наличие/отсутствие таблицы, API |
| Q-FIN-02 | Политика пропорционального начисления | Setting, алгоритм, возможно новые поля |
| Q-FIN-03 | Модель распределения платежей (PaymentAllocation vs по периоду) | Наличие таблицы PaymentAllocation |
| Q-FIN-04 | Алгоритм выбора тарифа; индивидуальные тарифы | Возможный FK Student.tariffId |
| Q-FIN-05 | Значения PaymentMethod | enum |
| Q-FIN-06 | Значения TariffPeriodType | enum |
| Q-FIN-10 | Набор типов FinancialAdjustment | enum |
| Q-ROOM-01 | Поле «Количество этажей» корпуса | Денормализация или вывод |
| Q-ROOM-02 | Поля Dormitory | Состав таблицы |
| Q-ROOM-03 | Значения статуса корпуса | enum |
| Q-STU-05 | Критерии физического удаления / сроки хранения | Правила сервиса |
| Q-STU-07/08 | Справочник типа документа; ограничения архивных | CHECK/валидация |
| Q-ACC-04 | Значения AccommodationStatus | enum |
| Q-BKP-01/02 | Расписание и ретеншен бэкапов | Setting, поведение AUTO |
| Q-DOC-03 | Типы и лимиты загружаемых файлов | Валидация |

> Решено 10.12.2026: Q-TECH-01 — `bcryptjs` (R-D-11); техническая реализация hash зафиксирована.

---

*Документ согласован с `ARCHITECTURE.md` (компоненты, хранение файлов), `API_SPECIFICATION.md` (все маршруты оперируют только описанными здесь сущностями и полями), `DEVELOPMENT_PLAN.md` (Этап 2 — миграции), `OPEN_QUESTIONS.md` (все `[ВОПРОС: id]`).*
