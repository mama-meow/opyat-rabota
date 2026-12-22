# API_SPECIFICATION.md — Спецификация REST API Dormitory Management System

**Версия документа:** 1.0 (ЭТАП 0)
**Статус:** На согласовании
**Основание:** `PROJECT_SPECIFICATION.md` v1.0, `ARCHITECTURE.md`, `DATABASE_DESIGN.md`
**Связанные документы:** `DEVELOPMENT_PLAN.md`, `OPEN_QUESTIONS.md`

> Маршруты оперируют **только** сущностями и полями из `DATABASE_DESIGN.md`. Расхождений с БД не допускается.

---

## 1. Общая информация об API

- Назначение: единственный контракт между Desktop Client (Electron Main от имени Renderer) и NestJS Backend.
- Транспорт: HTTP/1.1, JSON; файлы — multipart/form-response (бинарный поток) и multipart/form-data (загрузка).
- Доступ Renderer → API только через IPC-мост Electron Main (`ARCHITECTURE.md` §4.6, §5.3).
- Аутентификация — JWT; авторизация — роли `ADMIN`, `COMMANDANT`.

## 2. Архитектура REST API

- Ресурсно-ориентированные маршруты, префикс `/api/v1`.
- Мутации идут через сервисы NestJS с бизнес-проверками; контроллер не содержит логики.
- Stateless: каждый запрос несёт `Authorization: Bearer <token>`.

## 3. Базовый URL и версионирование

| Режим | Base URL |
|---|---|
| Локальный (по умолчанию) | `http://127.0.0.1:3200/api/v1` `[решено: порт 3200 — Q-TECH-04/R-D-13]` |
| LAN | `http://<IP-сервера>:3200/api/v1` |

- Версия в пути (`v1`); несовместимые изменения — новая версия.
- `GET /api/v1/health` — без аутентификации (см. §16.20).

## 4. Формат JSON

- Кодировка UTF-8; `Content-Type: application/json; charset=utf-8`.
- Ключи — camelCase; даты — ISO 8601 (`YYYY-MM-DD` для DATE, RFC 3339 для TIMESTAMPTZ); деньги — строки с двумя знаками после запятой (`"3000.00"`) во избежание ошибок float `[ПРИНЯТО]`.
- UUID — в нижнем регистре.

## 5. Общие правила именования маршрутов

- Множественное число ресурсов, kebab-case: `/financial-adjustments`.
- Вложенные ресурсы — только для чтения истории: `/students/:id/accommodations`.
- Операции-сценарии — отдельные POST: `/accommodations/relocate`, `/charges/generate`.
- Без глаголов в путях (create/update → POST/PATCH).

## 6. Формат успешных ответов

```json
{ "data": { "…": "объект или массив" } }
```

Список с пагинацией:

```json
{
  "data": [ { "…": "…" } ],
  "meta": { "page": 1, "limit": 20, "total": 137, "totalPages": 7 }
}
```

Экспорт файла — `200` + `Content-Type` файла (см. §21).

## 7. Формат ошибок

```json
{
  "error": {
    "code": "BUSINESS_RULE_VIOLATION",
    "message": "Комната не имеет свободных мест",
    "details": [ { "field": "roomId", "issue": "FULL" } ]
  }
}
```

| code | HTTP | Когда |
|---|---|---|
| `VALIDATION_ERROR` | 400 | Не прошла DTO-валидация |
| `UNAUTHORIZED` | 401 | Нет/истёк/неверен токен |
| `FORBIDDEN` | 403 | Роль не имеет права |
| `NOT_FOUND` | 404 | Ресурс не найден |
| `CONFLICT` | 409 | Уникальность/состояние (двойное заселение, дубль начисления) |
| `BUSINESS_RULE_VIOLATION` | 422 | Бизнес-проверка (вместимость, архив, закрытый период) |
| `IDEMPOTENCY_CONFLICT` | 409 | Повторный `Idempotency-Key` с другим телом |
| `PAYLOAD_TOO_LARGE` | 413 | Превышен лимит файла |
| `INTERNAL_ERROR` | 500 | Необработанная ошибка (без stack traces клиенту) |

`message` — на русском, без SQL и технических деталей (§13.4 ТЗ).

## 8. HTTP-коды ответов

`200` OK · `201` Created · `204` No Content (редко) · `400` · `401` · `403` · `404` · `409` · `413` · `422` · `500`.

## 9. Аутентификация

- `POST /api/v1/auth/login` → `{ data: { accessToken, expiresIn, user } }`.
- Далее: заголовок `Authorization: Bearer <accessToken>`.
- Токен — JWT (sub = userId, role, tokenVersion); срок — 12 часов (решено Q-TECH-04/R-D-13).
- `tokenVersion` пользователя сверяется при проверке токена (отзыв сессий).
- Refresh-токены не предусмотрены (повторный вход).

## 10. Авторизация и разграничение ролей

| Роль | Кратко |
|---|---|
| `ADMIN` | Полный доступ по §5.1 ТЗ |
| `COMMANDANT` | Повседневные операции по §5.2 ТЗ |

- Проверка — `@Roles(...)` + `RolesGuard` на **каждом** маршруте, кроме `auth/login`, `health`.
- Скрытие кнопок на Frontend не является защитой (§5 ТЗ).
- Права по маршрутам — в §16; состав согласован с §5 ТЗ; расхождения — в `OPEN_QUESTIONS.md` (Q-USER-01…03).

## 11. Общие правила валидации DTO

- class-validator; глобальный `ValidationPipe` (whitelist, transform, forbidNonWhitelisted).
- Неизвестные поля — `400 VALIDATION_ERROR` с `details[]`.
- Бизнес-проверки — в сервисах (не в DTO): `422 BUSINESS_RULE_VIOLATION`.
- Клиентская Zod-валидация — только UX.

## 12. Пагинация

Query: `page` (≥1, default 1), `limit` (1–100, default 20). Ответ — `meta` (§6).
Списки в §16 без явного указания — пагинируемые.

## 13. Поиск

- Общий `search` — по релевантным полям ресурса (сервер решает, по каким).
- Студенты: ФИО, группа, телефон, номер документа, номер комнаты (через связь) `[ТЗ §6.2]`.
- Регистрозависимость — нечувствительна (ILIKE).

## 14. Фильтрация

- Повторяемые/списковые: `status=ACTIVE,ARCHIVED` (через запятую).
- Диапазоны дат: `dateFrom`, `dateTo` (ISO date).
- Идентификаторы: `studentId`, `roomId`, `buildingId`, `dormitoryId`, `type`.
- Комбинации — AND; пустые значения игнорируются.

## 15. Сортировка

`sort=field:asc|desc` (default для списков — `createdAt:desc` либо специфичный). Белый список полей сортировки на сервере.

---

## 16. Спецификация маршрутов по модулям

Обозначения ролей: **A** = ADMIN, **C** = COMMANDANT.

### 16.1. Auth

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| POST | `/auth/login` | Вход | все (без токена) |
| GET | `/auth/me` | Текущий пользователь | A, C |
| POST | `/auth/logout` | Выход (клиентская инвалидация + опц. audit) | A, C |
| POST | `/auth/change-password` | Смена собственного пароля | A, C |

**POST `/auth/login`**
- Request DTO: `{ username: string (3–64), password: string (1–128) }`
- Пример: `{ "username": "admin", "password": "******" }`
- Успех `200`:
```json
{ "data": {
  "accessToken": "eyJhbGciOi…",
  "expiresIn": 43200,
  "user": { "id": "uuid", "username": "admin", "fullName": "…", "role": "ADMIN" }
} }
```
- Ошибки: `400` валидация; `401 UNAUTHORIZED` (неверные учётные данные — единое сообщение); `403 FORBIDDEN` (`isActive=false`).
- Проверки: bcryptjs compare (Q-TECH-01/R-D-11); аудит `AUTH_LOGIN` (успех/неуспех без пароля).

**POST `/auth/change-password`**
- DTO: `{ currentPassword, newPassword (min 8 — предположение Q-SEC-02) }`
- Ошибки: `401` неверный текущий; `400` правила сложности; инкремент `tokenVersion` (все сессии завершаются).

**Setup (первый запуск, без токена)**
- `GET /setup/status` → `200` `{ data: { needsSetup: boolean } }` — `true`, пока в БД нет ни одного пользователя.
- `POST /setup/first-admin` — создание первого ADMIN, работает только при `needsSetup=true`; иначе `409`. DTO: `{ username, password, fullName? }` (те же правила, что create пользователя). Успех `201` — пользователь без hash; AuditLog `SETUP_FIRST_ADMIN`. Гонка двух параллельных запросов закрывается advisory-блокировкой транзакции.
- Назначение: даёт первый вход в систему (Э3); обвязка окном setup-wizard при первом запуске Electron — Э10 (R-D-37).

### 16.2. Users (только ADMIN)

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/users` | Список (пагинация, `search`, `filter[role]`, `filter[isActive]`) | A |
| POST | `/users` | Создать пользователя | A |
| GET | `/users/:id` | Карточка | A |
| PATCH | `/users/:id` | Обновить (fullName, roleId, isActive, password — отдельно) | A |
| POST | `/users/:id/reset-password` | Админ-сброс пароля | A |
| GET | `/roles` | Справочник ролей `{ id, code, name, description }` — нужен UI для `roleId` в PATCH | A |

- Create DTO: `{ username, password, fullName?, role: "ADMIN"|"COMMANDANT" }`
- Пример: `{ "username": "commandant1", "password": "******", "fullName": "Иванов И.И.", "role": "COMMANDANT" }`
- Успех `201`: `{ "data": { "id": "uuid", "username": "commandant1", "role": "COMMANDANT", "isActive": true, "createdAt": "…" } }` (без hash)
- Ошибки: `409` username занят; `404` нет роли; `409` нельзя деактивировать последнего активного ADMIN `[ПРИНЯТО: R-D-38]`.
- Бизнес: пароль не возвращается никогда; PATCH не принимает `passwordHash`.

### 16.3. Students

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/students` | Список: `search` (ФИО, группа, телефон, № документа, № комнаты), `filter[status]`, `filter[living]` (`current\|none`), `filter[buildingId]`, сортировка, пагинация | A, C |
| POST | `/students` | Создать | A, C |
| GET | `/students/:id` | Карточка + текущая комната + сводка финансов | A, C |
| PATCH | `/students/:id` | Обновить; COMMANDANT — только белый список полей (R-D-39), иначе `403` | A, C |
| POST | `/students/:id/archive` | Архивировать; активное заселение → `409` (R-D-40) | A |
| POST | `/students/:id/restore` | Восстановить | A |
| GET | `/students/:id/accommodations` | История проживания | A, C |
| GET | `/students/:id/charges` | Начисления (реальные данные) | A, C |
| GET | `/students/:id/payments` | Платежи (реальные данные) | A, C |
| GET | `/students/:id/financial-history` | Сводная фин. история + долг (формула §11.4 БД) | A, C |
| GET | `/students/:id/documents` | Документы (список метаданных) | A, C |
| POST | `/students/:id/documents` | Загрузить документ (JSON + base64, R-D-42) | **A** |
| DELETE | `/students/:id/documents/:docId` | Удалить документ (+ файл с диска) | A |

> **Удаление студента:** маршрут `DELETE /students/:id` на Э4 **не реализуется** до ответа на Q-OPS-05 (R-D-41); физическое удаление не выполняется никакими операциями. Матрица прав по документам — R-D-43: загрузка только ADMIN (для COMMANDANT `403 FORBIDDEN`), просмотр — ADMIN и COMMANDANT, удаление — только ADMIN.

> **Белый список полей PATCH для COMMANDANT (R-D-39 / Q-USER-01):** `phone`, `registrationAddress`, `faculty`, `specialty`, `studentGroup`, `note`. Любое другое поле в запросе → `403 FORBIDDEN`. `status` через PATCH не меняется (архив — отдельный маршрут, только ADMIN). Для ADMIN — частичный Create без ограничений по составу полей (кроме `status`).

**Create student**
- DTO: `{ lastName, firstName, middleName?, birthDate?, gender?, phone?, registrationAddress?, educationalInstitution?, faculty?, specialty?, studentGroup?, documentType?, documentNumber?, note? }`
- Пример:
```json
{ "lastName": "Иванов", "firstName": "Иван", "middleName": "Иванович",
  "birthDate": "2004-05-12", "gender": "MALE", "phone": "+79990001122",
  "studentGroup": "ИВТ-21" }
```
- Успех `201`: `{ "data": { "id": "uuid", "status": "ACTIVE", "createdAt": "…", "…": "…" } }`
- Ошибки: `400` валидация ФИО/телефона/даты; `409` — не используется (дубли ФИО допустимы).
- Проверки: ФИО — обязательны; остальное — опционально `[ТЗ §6]`.

**PATCH `/students/:id`**
- DTO — частичный Create; `status` не меняется (архив — отдельный маршрут).
- COMMANDANT: проверка белого списка **до** применения изменений; поле вне списка → `403 FORBIDDEN` (в т.ч. присутствующее в запросе без изменения).
- Ошибки: `404`, `403`.

**POST `/students/:id/archive`**
- Проверка на Backend: наличие активного заселения → `409 Conflict` без изменения статуса (R-D-40); статус → `ARCHIVED`.
- Только ADMIN; для COMMANDANT маршрут → `403` (RolesGuard).

**POST `/students/:id/documents` (загрузка)**
- Только ADMIN (R-D-43); для COMMANDANT → `403 FORBIDDEN`.
- Транспорт (R-D-42): JSON через IPC-мост: `{ originalFileName, mimeType, description?, data }`, где `data` — base64 содержимое файла.
- Лимиты R-D-36: png/jpeg/webp/pdf ≤ 10 МБ (проверка размера и типа после base64-декодирования).
- Файл: `<dataDir>/storage/student-documents/<studentId>/<uuid>.<ext>` (безопасные имена, каталог данных, вне репозитория); в БД — путь относительно `storage/`.
- Успех `201`: метаданные документа.

**Просмотр/скачивание документа**
- Нет отдельного REST-метода: Renderer запрашивает IPC `files.read(filePath)` → Main читает файл (проверка: путь внутри `storage/`) и возвращает **data URL** (R-D-42). Прямого доступа Renderer к ФС нет.

**GET `/students/:id/financial-history`**
- Query: `dateFrom?`, `dateTo?`
- Успех:
```json
{ "data": {
  "studentId": "uuid",
  "totalCharged": "9000.00", "totalPaid": "7000.00",
  "totalAdjustments": "-0.00", "debt": "2000.00",
  "items": [ { "kind": "CHARGE", "date": "2026-01-01", "amount": "3000.00", "…": "…" } ]
} }
```
- Долг — строго по формуле `DATABASE_DESIGN.md` §11.4 без двойного учёта `[R-D-64]`: сводка (`totalCharged`, `totalPaid`, `totalAdjustments`, `debt`) всегда **за всё время**; `dateFrom/dateTo` фильтруют только элементы истории `items` `[R-D-58]`.

### 16.4. Dormitories

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/dormitories` | Список | A, C |
| POST | `/dormitories` | Создать | A |
| GET | `/dormitories/:id` | Карточка | A, C |
| PATCH | `/dormitories/:id` | Обновить | A |

- DTO: `{ name, address?, description? }`; ошибки: `409` имя занято, `404`.
- Удаление — не предусмотрено (Q-ROOM-04, решение R-D-46: CRUD без Delete).

### 16.5. Buildings

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/buildings` | Список: `filter[dormitoryId]`, `filter[status]` | A, C |
| POST | `/buildings` | Создать | A |
| GET | `/buildings/:id` | Карточка (этажи — отдельно) | A, C |
| PATCH | `/buildings/:id` | Обновить | A |
| GET | `/buildings/:id/occupancy` | Карта занятости: этажи → комнаты с вычисляемой занятостью | A, C |

**GET `/buildings/:id/occupancy`** (визуализация §7.5 ТЗ)
- Успех:
```json
{ "data": {
  "building": { "id": "uuid", "name": "Корпус №1" },
  "floors": [ { "floorNumber": 1, "rooms": [
    { "id": "uuid", "number": "101", "capacity": 4, "occupied": 2,
      "occupancy": "PARTIALLY_OCCUPIED", "condition": "AVAILABLE" } ] } ]
} }
```
- `occupancy` — вычисляется (не хранится) `[ТЗ §7.4]`.

### 16.6. Floors

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/floors` | Список: `filter[buildingId]` (обязателен) | A, C |
| POST | `/floors` | Создать | A |
| PATCH | `/floors/:id` | Обновить | A |

- DTO: `{ buildingId, floorNumber, name?, description? }`; `409` — дубль номера в корпусе.

### 16.7. Rooms

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/rooms` | Список: `filter[floorId]`, `filter[buildingId]`, `filter[condition]`, `filter[occupancy]`, `search` (номер) | A, C |
| POST | `/rooms` | Создать | A |
| GET | `/rooms/:id` | Карточка: данные, занятость, проживающие, фото, история заселений | A, C |
| PATCH | `/rooms/:id` | Обновить (`number`, `capacity`, `roomType`, `condition`, `description`) | A |
| POST | `/rooms/:id/photos` | Загрузка фото (JSON + base64, R-D-47) | A |
| PATCH | `/rooms/:id/photos/:photoId` | Сделать главной `{ isMain: true }` | A |
| DELETE | `/rooms/:id/photos/:photoId` | Удалить фото (ФС + запись) | A |

- Create DTO: `{ floorId, number, capacity, roomType?, description?, condition? }`
- Пример: `{ "floorId": "uuid", "number": "101", "capacity": 4 }`
- Успех `201` + объект комнаты (без вычисленной занятости; `occupancy` — в GET :id).
- Ошибки: `409` номер на этаже; `400` capacity < 1; `422` нельзя выставить «занятость» вручную — поле не принимается в DTO (защита §7.4 ТЗ).
- PATCH `condition`: только `AVAILABLE|MAINTENANCE|CLOSED` `[D1]`; при `MAINTENANCE/CLOSED` заселение будет отклоняться (§16.8).
- Загрузка фото — JSON + base64 через IPC-мост (R-D-42/R-D-47), не multipart; лимиты R-D-36 (png/jpeg/webp ≤ 10 МБ).

**GET `/rooms/:id`**
```json
{ "data": {
  "id": "uuid", "number": "101", "capacity": 4, "condition": "AVAILABLE",
  "occupancy": "PARTIALLY_OCCUPIED", "occupiedCount": 2,
  "residents": [ { "studentId": "uuid", "fullName": "Иванов Иван", "checkInDate": "2026-01-10" } ],
  "photos": [ { "id": "uuid", "filePath": "room-photos/<roomId>/<uuid>.jpg", "isMain": true } ],
  "recentAccommodations": [ { "…": "…" } ],
  "description": "…"
} }
```

### 16.8. Accommodations

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| POST | `/accommodations` | Заселение | A, C |
| POST | `/accommodations/:id/checkout` | Выселение | A, C |
| POST | `/accommodations/relocate` | Переселение | A, C |
| POST | `/accommodations/:id/cancel` | Отмена заселения | A `[ПРИНЯТО: R-D-54]` |
| GET | `/accommodations` | Список: `filter[status]`, `filter[studentId]`, `filter[roomId]`, `filter[buildingId]`, `dateFrom/To` (по check-in) | A, C |
| GET | `/accommodations/:id` | Карточка | A, C |

Права: COMMANDANT создаёт заселение, завершает активное, переселяет, просматривает историю; отмена — только ADMIN `[ТЗ §5.2, R-D-45/R-D-54]`. История по студенту/комнате — `GET /students/:id/accommodations` и `filter[studentId]`/`filter[roomId]` `[ТЗ §8.4]`.

**POST `/accommodations` (заселение)** — см. также §18.1
- DTO: `{ studentId, roomId, checkInDate }`
- Пример: `{ "studentId": "uuid", "roomId": "uuid", "checkInDate": "2026-09-01" }`
- Успех `201`: `{ "data": { "id": "uuid", "status": "ACTIVE", "checkInDate": "2026-09-01", … } }`
- Проверки (в порядке) `[ТЗ §8.1]`:
  1. студент существует → `404`;
  2. не архивирован → `422 STUDENT_ARCHIVED`;
  3. нет активного заселения → `409 ALREADY_ACCOMMODATED`;
  4. комната существует → `404`;
  5. не CLOSED → `422 ROOM_CLOSED`;
  6. не MAINTENANCE → `422 ROOM_MAINTENANCE`;
  7. есть места (транзакция + `FOR UPDATE`, подсчёт пересекающихся периодов `<> CANCELLED`) → `422 ROOM_FULL`;
  8. дата корректна: `checkInDate ≤ сегодня` (нижней границы нет — перенос бумажной истории) `[ПРИНЯТО: R-D-51]` → иначе `400`; период не пересекается с предыдущим завершённым проживанием (`checkInDate` > его `checkOutDate`) `[ПРИНЯТО: R-D-55]` → иначе `409`.
- Аудит: `ACCOMMODATION_CHECK_IN` (в транзакции, R-D-38).

**POST `/accommodations/:id/checkout`**
- DTO: `{ checkOutDate }` — только дата, без причины `[ПРИНЯТО: R-D-53]`.
- Ошибки: `404`; `422` запись не ACTIVE (уже выселена/отменена); `400` `checkOutDate < checkInDate`.
- Дата любая ≥ `checkInDate` (backdating разрешён, верхней границы нет) `[ПРИНЯТО: R-D-52]`; пересчёт занятости — вычисляется автоматически.
- Аудит: `ACCOMMODATION_CHECK_OUT`. Физического удаления нет `[ТЗ §8.2]`.

**POST `/accommodations/relocate`** — §18.3
- DTO: `{ studentId, newRoomId, date }`
- Семантика даты `[ПРИНЯТО: R-D-55]`: новая запись `checkInDate = date` (первый день в новой комнате), старая `checkOutDate = date − 1` (последний день в старой) — периоды не пересекаются (EXCLUDE), день `date` относится к новой комнате (R-D-19, без двойного счёта).
- Одна транзакция: завершение старой + check-in новой (все проверки заселения, кроме №3 — заменяется проверкой активного проживания) `[ТЗ §8.3]`.
- Ошибки: `404` студент/комната; `422` нет активного проживания; `422` новые `ROOM_CLOSED`/`ROOM_MAINTENANCE`/`ROOM_FULL`; `422` `date ≤ checkInDate` текущего проживания — переселение в день заселения или раньше (граница R-D-55); `400` `date > сегодня` (дата в будущем); `400` `newRoomId` совпадает с текущей комнатой.
- Аудит: `ACCOMMODATION_RELOCATE` — одна запись с обеими записями проживания.

**POST `/accommodations/:id/cancel`** — `[ПРИНЯТО: R-D-54]`
- DTO не нужен (тело пустое).
- Только ADMIN; COMMANDANT → `403`. Успех `200`: `{ "data": { …, "status": "CANCELLED", "checkOutDate": null } }`.
- `ACTIVE → CANCELLED` **без заполнения `checkOutDate`**; `404` записи; `422` запись не ACTIVE.
- CANCELLED ≠ выселение: проживание не закрывается датой выезда, запись не участвует в EXCLUDE и подсчёте вместимости, активность студента снимается частичным UNIQUE.
- Аудит: `ACCOMMODATION_CANCEL`.

**GET `/accommodations` (список/история)**
- Query общие: `page`, `limit`, `sort` (белые списки: `checkInDate`, `checkOutDate`, `createdAt`, `status`) + фильтры выше; `dateFrom`/`dateTo` — по `checkInDate`.
- Ответ: `{ data: [...], meta }` — поля: `id`, `studentId`, `fullName`, `roomId`, `roomNumber`, `floorNumber`, `buildingId`, `buildingName`, `checkInDate`, `checkOutDate`, `status`, `createdBy`, `createdAt`.
- Каждая запись содержит и завершённые, и отменённые (история) — фильтр `filter[status]` (по умолчанию без фильтра).

**GET `/accommodations/:id`** — карточка записи (те же поля + `updatedAt`; `updatedBy` отсутствует — в БД поля нет, DATABASE_DESIGN §8.10).

### 16.9. Tariffs

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/tariffs` | Список: `filter[status]`, `filter[activeOn]` (дата), `filter[studentId]` (индивидуальные тарифы) | A, C |
| POST | `/tariffs` | Создать | A |
| GET | `/tariffs/:id` | Карточка | A, C |
| PATCH | `/tariffs/:id` | Обновить → **создаёт новую версию** (закрывает validTo старой) §18.6 | A |

- DTO: `{ name, amount, periodType?, validFrom, validTo?, description? }`
- Пример: `{ "name": "Базовый месячный", "amount": "3000.00", "validFrom": "2026-01-01" }`
- Ошибки: `400` amount ≤ 0; `400` validTo ≤ validFrom; `409` пересечение периодов активных тарифов `[ПРИНЯТО: R-D-26]`.
- Изменение не переписывает начисления `[ТЗ §9.1]`.

### 16.10. Charges

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/charges` | Список: `filter[studentId]`, `filter[type]`, `filter[periodStart]`, `dateFrom/To`, `filter[paymentStatus]` (`open\|paid\|partial` — вычисл.) | A, C |
| POST | `/charges` | Ручное начисление | A |
| GET | `/charges/:id` | Карточка + аллокации | A, C |
| POST | `/charges/generate` | Авто-начисление за период §18.4 | A |

**POST `/charges`**
- DTO: `{ studentId, amount, periodStart, periodEnd, reason, tariffId? }`
- Ошибки: `422` студент архивирован; `422` период закрыт (R-D-18); `400` сумма/период; `409` — только для дублей AUTO (здесь не используется).
- Идемпотентность: `Idempotency-Key` обязателен (§19).
- Аудит: `CHARGE_CREATE`.

**POST `/charges/generate`**
- DTO: `{ year, month }` (календарный месяц)
- Успех `200`:
```json
{ "data": { "period": "2026-09", "created": 42, "skipped": 3, "chargeIds": ["…"] } }
```
- Проверки: только `ADMIN`; **только завершённые календарные месяцы** (`месяц < текущего`), иначе `422` (R-D-60); период OPEN; студенты с активным проживанием в периоде (по каждому проживанию отдельно — при переселении день не считается дважды, R-D-19); тариф по §11.5 БД (алгоритм — R-D-21, снимки тарифа и суммы); пропорция — `Setting finance.partialMonthPolicy` (R-D-19/R-D-62); частичный UNIQUE → `skipped` при дублях (идемпотентный повтор) `[ТЗ §9.2]`.
- Транзакционная целостность: одна транзакция на период; при отсутствии тарифа для кого-то из подходящих — полный откат (`422`, без частичных начислений); повторный запуск после исправления создаёт записи без дублей (R-D-60).
- Ошибки: `422` месяц не завершён; `422 PERIOD_CLOSED`; `422 NO_TARIFF_APPLICABLE` (если нет тарифа).

### 16.11. Payments

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/payments` | Список: `filter[studentId]`, `dateFrom/To`, `filter[method]`, `filter[status]` | A, C |
| POST | `/payments` | Регистрация платежа (в т.ч. частичного) §18.5 | A, C |
| GET | `/payments/:id` | Карточка + аллокации | A, C |
| POST | `/payments/:id/cancel` | Отмена ошибочного платежа (компенсация) | A |

**POST `/payments`**
- DTO: `{ studentId, amount, paymentDate, paymentMethod, relatedPeriodStart?, description?, allocations?: [{ chargeId, amount }] }`
- Пример (частичная оплата):
```json
{ "studentId": "uuid", "amount": "2000.00", "paymentDate": "2026-09-10",
  "paymentMethod": "CASH", "relatedPeriodStart": "2026-09-01" }
```
- Успех `201`: `{ "data": { "id": "uuid", "status": "POSTED", "amount": "2000.00", "allocations": [ { "chargeId": "uuid", "amount": "2000.00" } ] } }`
- Проверки: студент существует/не архивирован `[ПРИНЯТО: R-D-30]`; amount > 0; период не закрыт (для привязки); аллокация ≤ amount и ≤ остатка начисления; FIFO при авто-аллокации (если `allocations` не передан) — R-D-20/R-D-63.
- `allocations` (ручной выбор начислений) — **только ADMIN**; для COMMANDANT маршрут с `allocations` → `403` (R-D-59/R-D-63); C всегда получает авто-FIFO.
- Идемпотентность: `Idempotency-Key` обязателен.
- Ошибки: `400`, `404`, `422` (закрытый период, превышение остатка), `409 IDEMPOTENCY_CONFLICT`.
- COMMANDANT: доступ по ТЗ §5.2 «Регистрация платежей» `[ТЗ]`.
- Аудит: `PAYMENT_REGISTER`.

**POST `/payments/:id/cancel`**
- DTO: `{ reason }`
- Транзакция: INSERT `FinancialAdjustment(type=PAYMENT_CANCELLATION, paymentId, amount=payment.amount)` + UPDATE `Payment.status=REVERSED` + отмена активных аллокаций платежа (`→ CANCELLED`, constraint-триггер требует `0` активных аллокаций у REVERSED) `[ПРИНЯТО §11.3 БД]`; в сумму долга корректировка отдельно не входит — эффект через статус платежа (защита от двойного учёта, R-D-64).
- Только A `[ТЗ §5.2: C нет удаления финансовых операций]`; ошибки: `404`, `422` уже отменён, `422` период закрыт.
- Аудит: `PAYMENT_CANCEL`.

### 16.12. Financial Adjustments

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/financial-adjustments` | Список: `filter[studentId]`, `filter[type]`, `dateFrom/To` | A |
| POST | `/financial-adjustments` | Создать корректировку §18.6 | A |
| GET | `/financial-adjustments/:id` | Карточка | A |

- DTO: `{ studentId, type, amount, chargeId?, paymentId?, reason, adjustmentDate }`
- Типы: `CHARGE_CORRECTION | PAYMENT_CANCELLATION | REFUND | WRITE_OFF | PAYMENT_REALLOCATION` (набор — Q-FIN-10).
- Проверки: ссылки согласованы с типом (`CHARGE_CORRECTION` → chargeId обязателен); сумма > 0; период не закрыт; операции неизменяемы (PATCH/DELETE нет).
- Побочные эффекты по типам (R-D-65): `PAYMENT_CANCELLATION` — эквивалент отмены платежа (`amount` = сумма платежа, `REVERSED`, аллокации → `CANCELLED`); `REFUND` ≤ доступной суммы платежа + снятие активных аллокаций платежа на сумму возврата (с последних начислений; частичное уменьшение либо `CANCELLED`, без удаления — инвариант R-D-20 `Σ активных аллокаций ≤ payment_available`); `CHARGE_CORRECTION`/`WRITE_OFF` ≤ непогашенного остатка начисления; `PAYMENT_REALLOCATION` — отмена старых активных аллокаций платежа на `amount` + новая активная аллокация на `chargeId` (принадлежит тому же студенту).
- Последний рубеж — constraint-триггеры БД (`ALLOCATIONS_EXCEED_*` → `422`).
- Идемпотентность: `Idempotency-Key` обязателен. Аудит: `ADJUSTMENT_CREATE`.

### 16.13. Finance Periods

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/finance-periods` | Список периодов | A, C |
| POST | `/finance-periods/:year/:month/close` | Закрыть период | A |
| POST | `/finance-periods/:year/:month/reopen` | Открыть повторно | A |

- `close`: периода нет — создаётся OPEN и сразу закрывается (get-or-create, R-D-18); уже закрыт → `422`; при закрытии — запрет последующих начислений/платежей/корректировок в периоде (проверка в §16.10–12).
- `reopen`: только ADMIN (R-D-18), уже открыт → `422`.
- Аудит: `FINANCE_PERIOD_CLOSE` / `FINANCE_PERIOD_REOPEN` (DATABASE_DESIGN §12).
- Модель — R-D-18 (маршрут реализуется в Этапе 7, см. `DEVELOPMENT_PLAN.md`).

### 16.14. Finance Analytics

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/finance/analytics` | Финансовые показатели страницы «Финансы» (R-D-61) | **A** |

- Query: `dateFrom?`, `dateTo?` — ограничивают **только** показатели «начислено/оплачено за период»; долг и должники считаются за всё время `[R-D-58]`.
- Успех `200`:
```json
{ "data": {
  "dateFrom": "2026-09-01", "dateTo": "2026-09-30",
  "chargedInPeriod": "126000.00", "paidInPeriod": "98000.00",
  "debtorsCount": 51, "partiallyPaidCount": 34
} }
```
- `debtorsCount` — студенты с долгом > 0 за всё время; `partiallyPaidCount` — студенты хотя бы с одним частично погашенным начислением (0 < аллокации < эффективной суммы).
- Долг не смешивается с показателями периода; для COMMANDANT маршрут → `403` (R-D-59); полная аналитика Dashboard — §16.15, Этап 8.

### 16.15. Dashboard

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/dashboard/summary` | Карточки §11 ТЗ | A, C |
| GET | `/dashboard/charts` | Графики: `chart=checkins\|occupancy\|payments\|chargesVsPayments`, `dateFrom/To` | A, C |
| GET | `/dashboard/recent` | Последние заселения/выселения/платежи/админ-операции (limit) | A, C |

**GET `/dashboard/summary`**
```json
{ "data": {
  "totalStudents": 412, "currentResidents": 356,
  "freeBeds": 44, "occupiedRooms": 87, "freeRooms": 12,
  "debtorsCount": 51, "totalDebt": "154000.00"
} }
```
- Все значения — агрегаты Backend, без демо-чисел `[ТЗ §11]`.
- `totalStudents` — студенты `ACTIVE` (архив не считается); `currentResidents` — активные проживания; `freeBeds` = Σ вместимости активных комнат − занятые места; `freeRooms`/`occupiedRooms` — по активным проживаниям; `debtorsCount`/`totalDebt` — только долг > 0 (переплата не уменьшает сумму) `[R-D-58, R-D-64]`.

**GET `/dashboard/charts`** — Query: `chart` обязателен (`checkins|occupancy|payments|chargesVsPayments`), `dateFrom?`/`dateTo?` — `YYYY-MM-DD` (по умолчанию последние 12 месяцев; `occupancy` — снимок, период не нужен).
```json
{ "data": { "chart": "checkins", "points": [ { "period": "2026-09", "count": 4 } ] } }
```
- `checkins` — заселения (включая переселения) по месячным бакетам: `{ period, count }`.
- `occupancy` — по корпусам: `{ buildingId, name, beds, occupied, free, rate }` (`rate` — %, два знака).
- `payments` — суммы `POSTED`-платежей: `{ period, amount }` (строка, два знака).
- `chargesVsPayments` — эффективные начисления и оплаты: `{ period, charged, paid }`.
- Ошибки: `400` неизвестный `chart`, неверные даты, `dateFrom > dateTo`.

**GET `/dashboard/recent`** — Query: `limit?` 1–50 (по умолчанию 5; вне диапазона → `400`).
```json
{ "data": {
  "checkins": [ { "id", "studentId", "fullName", "building", "room", "checkInDate" } ],
  "checkouts": [ … ],
  "payments": [ … ],
  "adminOperations": [ { "id", "action", "entityType", "user", "description", "timestamp" } ]
} }
```
- `adminOperations` — из AuditLog без событий входа: `AUTH_LOGIN`, `AUTH_LOGOUT`, `SETUP_FIRST_ADMIN`.

### 16.16. Reports

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/reports/students` | `type=all\|residents\|archived\|groups`: общий список / проживающие / архивные / по группам | A, C* |
| GET | `/reports/rooms` | `type=list\|occupancy\|free\|buildings`: комнаты, занятость, свободные места, состояние корпусов | A, C* |
| GET | `/reports/accommodations` | `type=checkins\|checkouts\|relocations\|studentHistory`: заселения/выселения/переселения за период | A, C* |
| GET | `/reports/finance` | `type=charges\|payments\|debts\|studentHistory\|summary`: за период | **A** |
| GET | `/reports/:scope/export` | Экспорт: `format=pdf\|xlsx` + те же фильтры, что у предпросмотра (§16.16, §18.8) | A, C* |

> \* **[ПРИНЯТО: R-D-66, Q-USER-02 → DECIDED]** COMMANDANT видит отчёты: `students{all,residents}`, `rooms{list,occupancy}`, `accommodations` (все типы). Запрещено C (→ `403 FORBIDDEN` на Backend): `students{archived,groups}`, `rooms{free,buildings}`, весь `finance` (в т.ч. `summary`, `debts`, `studentHistory`) — как и в Э7 `[R-D-59]`. Проверка — на Backend, не только скрытие UI.

- Query общие: `type?` (по умолчанию: `students:all`, `rooms:list`, `accommodations:checkins`, `finance:charges`), `dateFrom?`, `dateTo?` (`YYYY-MM-DD`; для отчётов без периода → `400`), `buildingId?`, `status?` (только допустимые для раздела), `groupId?`, `studentId?` (**обязателен** для `type=studentHistory`), `sort?` (`field:asc|desc` с белым списком колонок) — фильтры сохраняются в экспорте `[ТЗ §10.1]`.
- Успех предпросмотра `200`:
```json
{ "data": {
  "scope": "finance", "type": "charges",
  "columns": [ { "key": "amount", "label": "Сумма", "type": "money" } ],
  "rows": [ { "amount": "3000.00" } ],
  "meta": { "total": 1, "dateFrom": "2026-09-01", "dateTo": "2026-09-30",
            "generatedAt": "…", "title": "…", "totals": { "amount": "9000.00" } }
} }
```
- `type` колонки: `string|number|money|date|percent`; `meta.totals` — итоги по `money`/`number`-колонкам на Decimal (суммы считает Backend `[R-D-57]`), `null` если считать нечего; отчёт `debts` — только строки с долгом > 0 `[R-D-58]`.
- Ошибки: `403` недоступный для роли тип; `400` неизвестный `scope`/`type`, не туда направленный фильтр, `dateFrom > dateTo`, неверная дата/`sort`/`status`, `studentHistory` без `studentId`.
- Экспорт: `GET /reports/:scope/export?format=pdf|xlsx` + те же query → `200` + буфер (`StreamableFile`), `Content-Disposition: attachment; filename="report-<scope>-<type>-<date>.<ext>"` (ASCII) → запись через IPC Main (§18.8); `format` иной → `400`.

### 16.17. Audit Logs

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/audit-logs` | Список: `filter[action]`, `filter[entityType]`, `filter[entityId]`, `filter[userId]`, `dateFrom/To` (YYYY-MM-DD), `limit`/`offset` | A |

- Только чтение: POST/PATCH/DELETE **отсутствуют** `[ТЗ §12, ПРИНЯТО D6]` — изменить/удалить журнал через API невозможно.
- Успех: `{ data: [...], meta: { page, limit, total, totalPages } }`; элемент `{ id, user: {id, username}, action, entityType, entityId, timestamp, previousValues, newValues, description }`.
- Секреты в снимках вырезаются (deny-list: пароли/токены/ключи), пароли никогда не пишутся `[Этап 9]`.
- Неверная дата фильтра → `400`.

### 16.18. Backups

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/backups` | Список метаданных `{ data: [...] }` | A |
| POST | `/backups` | Создать ручную копию §18.9 → `201 { data: { id, status: "RUNNING" } }` | A |
| GET | `/backups/:id` | Детали/статус (polling до `COMPLETED\|FAILED`) | A |
| POST | `/backups/:id/restore` | Подготовка восстановления → `202 { data: { backupId, status: "RESTORING" } }` | A |
| POST | `/backups/:id/restore/complete` | Успешное завершение restore → `200 { data: { …, status: "RESTORED" } }` | A |
| POST | `/backups/:id/restore/abort` | Отмена restore → `200` | A |
| DELETE | `/backups/:id` | Удалить копию → `200 { data: { id } }` | A |

- Create (асинхронно `[Q-BKP-03, R-D-71]`): `pg_dump -Fc` + копия `storage/` + `manifest.json` → проверки (exit code, размер, `pg_restore --list`, sha256) → `COMPLETED|FAILED`; `errorMessage` без путей/секретов/паролей `[R-D-71]`.
- Авто-копии: расписание `backup.schedule` (§16.19), тип `AUTO`, не чаще 1/сутки; пропущенный запуск выполняется при старте Backend (catch-up) `[R-D-69]`.
- Удаление: только ADMIN, без автоудаления `[R-D-70]`; `422` — копия `RUNNING` или идёт операция/restore; `404` — нет копии.
- Restore пошагово `[R-D-71]`: **prepare** (валидации: только `COMPLETED` с файлами, нет параллельных операций → иначе `422`; `system.maintenance`=true, план `<dataDir>/backups/.restore-plan.json`, состояние в Setting `system.restore` — переживает рестарт) → **Electron IPC `backups:restore`** (стоп Backend → `pg_restore --clean --if-exists --dbname` → замена `storage/` → старт, ARCHITECTURE §5.3/§13) → **complete** (снятие maintenance, согласование строки копии с диском, audit `RESTORE_COMPLETE`) либо **abort** (audit `RESTORE_ABORT`).
- В режиме maintenance мутации → `422` (`MaintenanceGuard`); разрешены чтение, login/logout и `restore/complete|abort`.
- Аудит: `BACKUP_CREATE`, `BACKUP_DELETE`, `RESTORE_PREPARE`, `RESTORE_COMPLETE`, `RESTORE_ABORT` (ТЗ §12).

### 16.19. Settings

| Метод | URL | Назначение | Роли |
|---|---|---|---|
| GET | `/settings` | Все настройки whitelist `{ data: [...] }` | A |
| GET | `/settings/:key` | Одна настройка → `{ data: { key, value, description, updatedAt } }` | A |
| PATCH | `/settings/:key` | Обновить `{ value }` → `200 { data: … }` | A |

- Ключи (whitelist, только они видны и изменяемы): `finance.partialMonthPolicy` (`proportional|full`, default `proportional`), `backup.schedule` (`{ enabled: boolean, time: "HH:MM" }`, default ежедневно 00:00) `[R-D-69]`, `system.maintenance` (boolean, **readonly** — ставится/снимается только restore-процедурой).
- Ошибки: `404` неизвестный ключ (не в whitelist); `400` неверный формат value либо запись readonly-ключа; мутации в maintenance → `422`.
- PATCH пишет аудит `SETTINGS_UPDATE` (ТЗ §14); значение читается другими сервисами через `getValue`.
- COMMANDANT: нет доступа `[ТЗ §5.2]`.

### 16.20. Health

| Метод | URL | Роли | Назначение |
|---|---|---|---|
| GET | `/health` | без токена | `{ data: { status: "ok", db: "up", version: "…" } }`; `db` — результат Prisma `SELECT 1`; при `db=down` — `503` |

Используется Electron Main для readiness (ARCHITECTURE §5.4).

---

## 17. Сводная таблица маршрутов

| # | Метод | URL | Роли | Модуль |
|---|---|---|---|---|
| 1 | GET | `/health` | — | System |
| 2 | POST | `/auth/login` | — | Auth |
| 3 | GET | `/auth/me` | A, C | Auth |
| 4 | POST | `/auth/logout` | A, C | Auth |
| 5 | POST | `/auth/change-password` | A, C | Auth |
| 6 | GET | `/users` | A | Users |
| 7 | POST | `/users` | A | Users |
| 8 | GET | `/users/:id` | A | Users |
| 9 | PATCH | `/users/:id` | A | Users |
| 10 | POST | `/users/:id/reset-password` | A | Users |
| 11 | GET | `/students` | A, C | Students |
| 12 | POST | `/students` | A, C | Students |
| 13 | GET | `/students/:id` | A, C | Students |
| 14 | PATCH | `/students/:id` | A, C (белый список R-D-39) | Students |
| 15 | POST | `/students/:id/archive` | A | Students |
| 16 | POST | `/students/:id/restore` | A | Students |
| 17 | — | `DELETE /students/:id` — **не реализуется** (R-D-41, до Q-OPS-05) | — | Students |
| 18 | GET | `/students/:id/accommodations` | A, C | Students |
| 19 | GET | `/students/:id/charges` | A, C | Students |
| 20 | GET | `/students/:id/payments` | A, C | Students |
| 21 | GET | `/students/:id/financial-history` | A, C | Students |
| 22 | GET | `/students/:id/documents` | A, C | Students |
| 23 | POST | `/students/:id/documents` | A (R-D-43) | Students |
| 24 | DELETE | `/students/:id/documents/:docId` | A | Students |
| 25 | GET | `/dormitories` | A, C | Dormitories |
| 26 | POST | `/dormitories` | A | Dormitories |
| 27 | GET | `/dormitories/:id` | A, C | Dormitories |
| 28 | PATCH | `/dormitories/:id` | A | Dormitories |
| 29 | GET | `/buildings` | A, C | Buildings |
| 30 | POST | `/buildings` | A | Buildings |
| 31 | GET | `/buildings/:id` | A, C | Buildings |
| 32 | PATCH | `/buildings/:id` | A | Buildings |
| 33 | GET | `/buildings/:id/occupancy` | A, C | Buildings |
| 34 | GET | `/floors` | A, C | Floors |
| 35 | POST | `/floors` | A | Floors |
| 36 | PATCH | `/floors/:id` | A | Floors |
| 37 | GET | `/rooms` | A, C | Rooms |
| 38 | POST | `/rooms` | A | Rooms |
| 39 | GET | `/rooms/:id` | A, C | Rooms |
| 40 | PATCH | `/rooms/:id` | A | Rooms |
| 41 | POST | `/rooms/:id/photos` | A | Rooms |
| 42 | PATCH | `/rooms/:id/photos/:photoId` | A | Rooms |
| 43 | DELETE | `/rooms/:id/photos/:photoId` | A | Rooms |
| 44 | POST | `/accommodations` | A, C | Accommodations |
| 45 | POST | `/accommodations/:id/checkout` | A, C | Accommodations |
| 46 | POST | `/accommodations/relocate` | A, C | Accommodations |
| 47 | GET | `/accommodations` | A, C | Accommodations |
| 48 | GET | `/accommodations/:id` | A, C | Accommodations |
| 49 | POST | `/accommodations/:id/cancel` | A (R-D-54) | Accommodations |
| 50 | GET | `/tariffs` | A, C | Tariffs |
| 51 | POST | `/tariffs` | A | Tariffs |
| 52 | GET | `/tariffs/:id` | A, C | Tariffs |
| 53 | PATCH | `/tariffs/:id` | A | Tariffs |
| 54 | GET | `/charges` | A, C | Charges |
| 55 | POST | `/charges` | A | Charges |
| 56 | GET | `/charges/:id` | A, C | Charges |
| 57 | POST | `/charges/generate` | A | Charges |
| 58 | GET | `/payments` | A, C | Payments |
| 59 | POST | `/payments` | A, C | Payments |
| 60 | GET | `/payments/:id` | A, C | Payments |
| 61 | POST | `/payments/:id/cancel` | A | Payments |
| 62 | GET | `/financial-adjustments` | A | Fin. Adj. |
| 63 | POST | `/financial-adjustments` | A | Fin. Adj. |
| 64 | GET | `/financial-adjustments/:id` | A | Fin. Adj. |
| 65 | GET | `/finance-periods` | A, C | Fin. Periods |
| 66 | POST | `/finance-periods/:year/:month/close` | A | Fin. Periods |
| 67 | POST | `/finance-periods/:year/:month/reopen` | A | Fin. Periods |
| 68 | GET | `/finance/analytics` | A | Fin. Analytics |
| 69 | GET | `/dashboard/summary` | A, C | Dashboard |
| 70 | GET | `/dashboard/charts` | A, C | Dashboard |
| 71 | GET | `/dashboard/recent` | A, C | Dashboard |
| 72 | GET | `/reports/students` | A, C* | Reports |
| 73 | GET | `/reports/rooms` | A, C* | Reports |
| 74 | GET | `/reports/accommodations` | A, C* | Reports |
| 75 | GET | `/reports/finance` | A | Reports |
| 76 | GET | `/reports/:scope/export` | A, C* | Reports |
| 77 | GET | `/audit-logs` | A | Audit |
| 78 | GET | `/backups` | A | Backups |
| 79 | POST | `/backups` | A | Backups |
| 80 | GET | `/backups/:id` | A | Backups |
| 81 | POST | `/backups/:id/restore` | A | Backups |
| 82 | POST | `/backups/:id/restore/complete` | A | Backups |
| 83 | POST | `/backups/:id/restore/abort` | A | Backups |
| 84 | DELETE | `/backups/:id` | A | Backups |
| 85 | GET | `/settings` | A | Settings |
| 86 | GET | `/settings/:key` | A | Settings |
| 87 | PATCH | `/settings/:key` | A | Settings |
| 88 | GET | `/setup/status` | — | Setup |
| 89 | POST | `/setup/first-admin` | — | Setup |

`C*` — предположение до Q-USER-02 (по Q-USER-01 решение принято — R-D-39). Удаление корпусов/этажей/комнат не предусмотрено (Q-ROOM-04, решение R-D-46).

---

## 18. Сложные операции (пошагово)

### 18.1. Заселение

1. Валидация DTO → 2. `GET` студента/комнаты (404) → 3. статусы (422: архив, активное заселение — 409, CLOSED, MAINTENANCE) → 4. транзакция: `SELECT room FOR UPDATE` → подсчёт периодов `<> CANCELLED`, пересекающихся с новым (422 `ROOM_FULL`) → 5. дата: `checkInDate ≤ сегодня` (400, R-D-51) и `> checkOutDate` предыдущего завершённого проживания (409, R-D-55) → 6. INSERT (`ON CONFLICT` по частичному индексу → 409) → 7. AuditLog (`logInTx` — атомарно с изменением, R-D-38) → 8. COMMIT → 9. `201`.
- Сбой на любом шаге — откат (нет частичных записей).

### 18.2. Выселение

1. Найти ACTIVE-запись (404/422) → 2. дата ≥ checkIn (400); дата любая, включая прошлые (R-D-52), без причины (R-D-53) → 3. UPDATE status/checkOutDate (в транзакции) → 4. AuditLog → 5. `200`.
- История сохраняется, запись не удаляется `[ТЗ §8.2]`.

### 18.3. Переселение

1. Найти активное проживание студента (404 студент; 422, если нет) → 2. `400`, если `newRoomId` = текущая комната → 3. транзакция: `FOR UPDATE` обеих комнат (фиксированный порядок — анти-deadlock) → проверки новой комнаты (404/422 `ROOM_CLOSED`/422 `ROOM_MAINTENANCE`) → вместимость (422 `ROOM_FULL`) → даты: `date ≤ сегодня` (400), `date > checkInDate` старой записи (422, R-D-55) → 4. завершение старой: `checkOutDate = date − 1`, статус `COMPLETED` (WHERE `status = ACTIVE`, иначе 422) → 5. INSERT новой: `checkInDate = date`, статус `ACTIVE` → 6. AuditLog `ACCOMMODATION_RELOCATE` (обе записи, `logInTx`) → 7. COMMIT → 8. `201`.
- Обе записи проживания сохраняются `[ТЗ §18]`; периоды не пересекаются — EXCLUDE, день `date` относится к новой комнате `[R-D-55, R-D-19]`.

### 18.4. Создание начислений (авто)

1. Проверка роли/периода (422 CLOSED) → 2. транзакция → 3. выборка активных студентов периода → 4. выбор тарифа (422, если нет) → 5. расчёт суммы (политика R-D-19) → 6. bulk INSERT с ON CONFLICT DO NOTHING → 7. подсчёт created/skipped → 8. COMMIT → 9. AuditLog (`CHARGE_AUTO_GENERATE` сводной) → 10. `200`.
- Повторный вызов → created=0, skipped=N (идемпотентность) `[ТЗ §9.2]`.

### 18.5. Регистрация платежа

1. `Idempotency-Key` (повтор с тем же ключом и телом → вернуть исходный ответ; с другим телом → 409) → 2. проверки студента/периода → 3. транзакция: INSERT Payment → аллокация FIFO (или из DTO) → INSERT PaymentAllocation → 4. COMMIT → 5. AuditLog → 6. `201` с аллокациями.
- Частичная оплата: аллокация < полного остатка — остаток debt уменьшается на сумму `[ТЗ §9.4]`.

### 18.6. Финансовые корректировки

1. `Idempotency-Key` → 2. валидация связей тип↔ссылка → 3. проверка периода OPEN → 4. транзакция: INSERT FinancialAdjustment (+ UPDATE Payment.status при отмене) → 5. COMMIT → 6. AuditLog → 7. `201`.
- Физического удаления/UPDATE исходных операций нет `[ТЗ §9.5]`.

### 18.7. Архивация и восстановление студента

- **Archive:** проверки: нет активного заселения (иначе 422 — сначала выселить) `[ПРИНЯТО: R-D-30]` → UPDATE status=ARCHIVED → AuditLog → `200`. Финансы/история не трогаются `[ТЗ §6.3]`.
- **Restore:** UPDATE status=ACTIVE → AuditLog → `200`.
- **Delete:** проверка зависимостей (§10.4 БД) → при наличии `409` + список → иначе каскад/удаление → AuditLog (снимок) → `200`.

### 18.8. Экспорт отчётов

1. Роль/валидация фильтров (в т.ч. матрица R-D-66) → 2. сборка данных (те же запросы, что предпросмотр) → 3. генерация: PDFKit (TTF кириллица — Roboto, R-D-67) либо ExcelJS → 4. `200` + `Content-Type: application/pdf` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `Content-Disposition: attachment; filename="report-<scope>-<type>-<date>.<ext>"`, тело — буфер → 5. AuditLog `REPORT_EXPORT` (пишется Backend при генерации).
- Фильтры идентичны предпросмотру `[ТЗ §10.1]`.
- **Транспорт `[ПРИНЯТО: R-D-68]`**: бинарник **не проходит** через `backend:request` (без base64 в JSON). Renderer описывает запрос → отдельный white-list IPC `files:exportReport` → **Main сам** обращается к Backend (`GET /reports/:scope/export`, `Authorization: Bearer`, таймаут 60 с, размер ≤ 50 МБ) → save-dialog → запись на диск. White-list в Main: scopes (`students|rooms|accommodations|finance`), formats (`pdf|xlsx`), ключи query, проверка origin окна. Коды ошибок IPC: `VALIDATION_ERROR`, `BACKEND_UNAVAILABLE`, `EXPORT_CANCELED`, `EXPORT_WRITE_FAILED`; `EXPORT_CANCELED` (отмена диалога) — не ошибка. Права проверяются на Backend (403 → ошибка IPC).

### 18.9. Создание и восстановление резервной копии

**Create:** 1. INSERT Backup(RUNNING) → 2. `pg_dump` + копия storage + manifest → 3. проверка (размер/читаемость) → 4. UPDATE COMPLETED(+fileSize) либо FAILED(+errorMessage) → 5. AuditLog → ответ по статусу.

**Restore:** 1. только A; 2. запрет параллельных мутаций (Setting maintenance=true; новые мутации → 422) → 3. подтверждение клиента (опасная операция) → 4. остановка Backend (Electron, §5.4) → 5. `pg_restore` + восстановление storage → 6. запуск Backend → 7. снятие maintenance → 8. health-check → 9. AuditLog `BACKUP_RESTORE` → 10. `200`.
- Ошибки: `422` идёт операция; `422` копия не COMPLETED; `500` с описанием (без секретов).

---

## 19. Правила транзакций и идемпотентности

| Операция | Транзакция | Идемпотентность |
|---|---|---|
| Заселение/выселение/переселение/отмена | Обязательна (§16.8, §18.1–18.3) | Частичный UNIQUE + проверки |
| Платёж | Обязательна | `Idempotency-Key` (обязателен) |
| Ручное начисление | Обязательна | `Idempotency-Key` |
| Генерация начислений | Обязательна (на период) | UNIQUE AUTO-записей; повтор — created=0 |
| Корректировка | Обязательна | `Idempotency-Key` |
| Закрытие периода | Обязательна | Повтор → 422 |
| Архив/restore/настройки | Обязательна (где применимо) | Естественные проверки |

`Idempotency-Key`: заголовок, UUID; хранение — таблица `IdempotencyKey` в PostgreSQL `[ПРИНЯТО: R-D-56]`: уникальность по (пользователь, endpoint, ключ), хеш нормализованного тела, HTTP-статус и тело исходного ответа; повтор идентичного тела → сохранённый ответ, другое тело → `409 IDEMPOTENCY_CONFLICT`, конкурентные повторы не создают дублей (unique + транзакционная согласованность с операцией); запись операции и результата идемпотентности — одной транзакцией. Срок жизни ключа — 24 ч, истёкшие записи очищаются; до истечения срока ключ неповторяем. Секреты (пароли, токены) в таблицу не сохраняются.

## 20. Защита от конкурентных запросов

- Финансовые и жилищные мутации сериализуются блокировками строк (`FOR UPDATE`) — `DATABASE_DESIGN.md` §16.
- Двойной клик/повтор: `Idempotency-Key` (финансы) + уникальные индексы (заселение, AUTO-начисления).
- Два пользователя в одну комнату: подсчёт под блокировкой строки комнаты → вторая транзакция видит полную → `422 ROOM_FULL`.
- Тесты §18 ТЗ покрывают сценарии одновременности и сбоя.

## 21. Работа с фотографиями и файлами

**Загрузка** (`POST /rooms/:id/photos`, `POST /students/:id/documents`) — единый механизм (R-D-42/R-D-47):
- Транспорт: JSON `{ originalFileName, mimeType, data (base64), isMain?, description? }` через IPC `request` (Renderer → Main → HTTP JSON к Backend); multipart не используется.
- Путь: Backend валидирует тип/размер (R-D-36: изображения png/jpeg/webp ≤ 10 МБ; документы pdf/png/jpeg ≤ 10 МБ), проверяет сигнатуру, генерирует UUID-имя, пишет в `storage/...`, создаёт запись → `201` с метаданными.
- Лимиты применяются и на Backend, и при выборе файла на Frontend (R-D-50).
- Ошибки: `413` (превышен размер), `400` неверный тип/сигнатура/имя, `404`.

**Скачивание/экспорт:** §18.8; Renderer не имеет прямого доступа к ФС.

**URL изображений:** не отдаём абсолютных путей; клиент получает `filePath`/`photoId`, а рендер изображения — через IPC `files.read` (Main читает и возвращает data URL) — R-D-42 (DECIDED 15.12.2026).

## 22. Взаимодействие Frontend с Backend

1. `services/` вызывает `window.dormitoryApi.backend.request({ method, path, query, body, idempotencyKey? })`.
2. Main добавляет base URL, `Authorization`, `Content-Type`, выполняет fetch, возвращает `{ status, body }` либо бросает типизированную ошибку.
3. Хук `useApi` маппит результат в состояние (loading/data/error), инвалидирует связанные запросы после мутаций.
4. Единая обработка 401 → разлогин; 403 → сообщение «Недостаточно прав»; 422 → показ `message` + `details`.

## 23. Принципы обработки ошибок на клиенте

- Показывать `error.message` (русский); не показывать `code`/stack/sql (§13.4 ТЗ).
- Ошибки валидации формы — зеление полей из `details[]`.
- 409/422 в операциях — модальные понятные сообщения + что делать.
- Сетевые/500 — toast + предложение повторить; при недоступности Backend — состояние из §9.3 ARCHITECTURE.
- Подтверждение опасных действий (удаление, отмена платежа, restore) — до отправки запроса.

## 24. Согласованность с DATABASE_DESIGN.md

- Все DTO используют поля §8 `DATABASE_DESIGN.md` (camelCase).
- Ответы не содержат `passwordHash`, `tokenVersion`, абсолютных путей, `previousValues` секретов.
- Вычисляемые поля (`occupancy`, `debt`, `occupiedCount`) не являются колонками и всегда рассчитываются Backend.

---

*Спецификация согласована с `DATABASE_DESIGN.md` (сущности), `ARCHITECTURE.md` (IPC-модель, роли), `DEVELOPMENT_PLAN.md` (этапы API), `OPEN_QUESTIONS.md` (помеченные `C*` и `[ПРЕДПОЛОЖЕНИЕ]`).*
