/**
 * Тестовое наполнение для ручной приёмки (не production):
 *   - общежитие и два корпуса с адресами и описаниями;
 *   - три этажа и комнаты разной вместимости/состояния;
 *   - студенты с основными сведениями (включая архивного);
 *   - активные и завершённые заселения;
 *   - тарифы (общий, исторический, индивидуальный), финансовые периоды,
 *     начисления, платежи, распределения и корректировка (модуль Э7–Э8);
 *   - учётная запись komendant (роль COMMANDANT, пароль — bcrypt-хеш).
 *
 * Идемпотентность: каждый объект ищется по естественному ключу и создаётся
 * только при отсутствии; существующие данные не удаляются и не перезаписываются
 * (поля адреса/описания заполняются только если они NULL), пароль
 * существующего komendant не перезаписывается. Искусственная история
 * AuditLog не создаётся.
 *
 * Запуск: npm run db:seed:test   (NODE_ENV=production → отказ)
 * DATABASE_URL — из окружения либо из %LOCALAPPDATA%\DormitoryManagement\secrets.env.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { PrismaClient } = require('@prisma/client');
const { hash } = require('bcryptjs');

if (process.env.NODE_ENV === 'production') {
  console.error('Отказ: тестовые данные не создаются в production-режиме (NODE_ENV=production).');
  process.exit(1);
}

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

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL не задан: запустите npm run secrets:init либо задайте переменную.');
  process.exit(1);
}

/** Пароль тестового коменданта задан в задаче; в БД уходит только bcrypt-хеш. */
const KOMENDANT_USERNAME = 'komendant';
const KOMENDANT_PASSWORD = 'Komendant2026!';
const BCRYPT_ROUNDS = 10; // как в SetupService (src/backend/modules/setup)

const DORMITORY_NAME = 'Общежитие № 1';
const DORMITORY_ADDRESS = 'г. Тестовск, ул. Учебная, 1';
const DORMITORY_DESCRIPTION =
  'Главное общежитие учебного корпуса: два корпуса, 3 этажа, комнаты на 1–4 человека.';

const BUILDING_A_NAME = 'Корпус А';
const BUILDING_A_ADDRESS = 'г. Тестовск, ул. Учебная, 1, стр. А';
const BUILDING_A_DESCRIPTION = 'Корпус А: этажи 1–2, комнаты 101–104 и 201–202.';

const BUILDING_B_NAME = 'Корпус Б';
const BUILDING_B_ADDRESS = 'г. Тестовск, ул. Учебная, 5, стр. Б';
const BUILDING_B_DESCRIPTION =
  'Корпус Б: ремонтный и однокомнатный фонд, комната 106 на ремонте.';

const FLOOR_A1_NUMBER = 1;
const FLOOR_A2_NUMBER = 2;
const FLOOR_B1_NUMBER = 1;

/** [номер, вместимость, тип, описание] — создание; существующие не трогаем. */
const ROOMS_A1 = [
  ['101', 2, 'Двухместная', 'Двухместная комната в блоке с санузлом.'],
  ['102', 2, 'Двухместная', 'Двухместная комната, окна во двор.'],
  ['103', 3, 'Трёхместная', 'Трёхместная комната для первого курса.'],
  ['104', 2, 'Двухместная', 'Двухместная комната, свободна к заселению.'],
];
const ROOMS_A2 = [
  ['201', 4, 'Четырёхместная', 'Четырёхместная комната повышенной вместимости.'],
  ['202', 1, 'Одноместная', 'Одноместная комната: закрыта до ремонта.', 'CLOSED'],
];
const ROOMS_B1 = [
  ['105', 1, 'Одноместная', 'Одноместная комната для вспомогательного фонда.'],
  ['106', 4, 'Четырёхместная', 'Четырёхместная комната: требуется покраска.', 'MAINTENANCE'],
  ['107', 2, 'Двухместная', 'Двухместная комната в новом корпусе.'],
];

/** Заполняемые при отсутствии поля существующих строк (NULL → значение). */
const FILL = {
  dormitory: {
    address: DORMITORY_ADDRESS,
    description: DORMITORY_DESCRIPTION,
  },
  buildingA: {
    address: BUILDING_A_ADDRESS,
    description: BUILDING_A_DESCRIPTION,
  },
  buildingB: {
    address: BUILDING_B_ADDRESS,
    description: BUILDING_B_DESCRIPTION,
  },
  floorName: (number) => (number === 1 ? 'Первый этаж' : 'Второй этаж'),
};

const STUDENTS = [
  { lastName: 'Иванов', firstName: 'Иван', middleName: 'Иванович', gender: 'MALE' },
  { lastName: 'Петров', firstName: 'Пётр', middleName: 'Петрович', gender: 'MALE' },
  { lastName: 'Сидорова', firstName: 'Анна', middleName: 'Сергеевна', gender: 'FEMALE' },
  { lastName: 'Козлов', firstName: 'Дмитрий', middleName: 'Алексеевич', gender: 'MALE' },
];

/** Студенты с полными основными сведениями (ТЗ §6.1) + архивный. */
const RICH_STUDENTS = [
  {
    lastName: 'Кузнецов',
    firstName: 'Артём',
    middleName: 'Игоревич',
    gender: 'MALE',
    birthDate: '2004-03-12',
    phone: '+7 900 111-22-33',
    registrationAddress: 'г. Тестовск, ул. Школьная, 12, кв. 5',
    educationalInstitution: 'Тестовый политехнический институт',
    faculty: 'Информатика и вычислительная техника',
    specialty: 'Программная инженерия',
    studentGroup: 'Тест-2026',
    documentType: 'Паспорт',
    documentNumber: '4512 678901',
    note: 'Тестовые данные для приёмки Этапа 10.',
  },
  {
    lastName: 'Смирнова',
    firstName: 'Екатерина',
    middleName: 'Павловна',
    gender: 'FEMALE',
    birthDate: '2005-07-24',
    phone: '+7 900 444-55-66',
    registrationAddress: 'г. Тестовск, пр. Научный, 3, кв. 18',
    educationalInstitution: 'Тестовый политехнический институт',
    faculty: 'Экономика и управление',
    specialty: 'Финансы и кредит',
    studentGroup: 'Тест-2026',
    documentType: 'Паспорт',
    documentNumber: '4512 678902',
    note: 'Тестовые данные для приёмки Этапа 10.',
  },
  {
    lastName: 'Тарасов',
    firstName: 'Архивный',
    middleName: 'Тестович',
    gender: 'MALE',
    birthDate: '2003-11-02',
    phone: '+7 900 777-88-99',
    registrationAddress: 'г. Тестовск, ул. Архивная, 1',
    educationalInstitution: 'Тестовый политехнический институт',
    faculty: 'Информатика и вычислительная техника',
    specialty: 'Программная инженерия',
    studentGroup: 'Тест-2025',
    documentType: 'Паспорт',
    documentNumber: '4512 678903',
    status: 'ARCHIVED',
    note: 'Архивный студент: проверка фильтра и восстановления.',
  },
];

const STUDENT_GROUP = 'Тест-2026';

/**
 * Заселения: 3 активных + 2 завершённых (ТЗ §8). Ключи — «Фамилия Имя»
 * и номер комнаты; периоды одного студента не пересекаются (EXCLUDE).
 */
const ACCOMMODATIONS = [
  { student: 'Иванов Иван', room: '101', checkIn: '2026-09-01', checkOut: null, status: 'ACTIVE' },
  { student: 'Петров Пётр', room: '101', checkIn: '2026-10-01', checkOut: null, status: 'ACTIVE' },
  { student: 'Сидорова Анна', room: '103', checkIn: '2026-09-01', checkOut: null, status: 'ACTIVE' },
  {
    student: 'Сидорова Анна',
    room: '103',
    checkIn: '2025-09-01',
    checkOut: '2026-06-30',
    status: 'COMPLETED',
  },
  {
    student: 'Козлов Дмитрий',
    room: '102',
    checkIn: '2025-09-01',
    checkOut: '2026-01-31',
    status: 'COMPLETED',
  },
];

const TARIFF_HISTORICAL = {
  name: 'Стандарт 2025',
  amount: '3200.00',
  validFrom: '2025-01-01',
  validTo: '2025-12-31',
  status: 'INACTIVE',
  isDefault: true,
  description: 'Исторический общий тариф 2025 года (закрыт).',
};
const TARIFF_DEFAULT = {
  name: 'Общий тариф 2026',
  amount: '3500.00',
  validFrom: '2026-01-01',
  validTo: null,
  status: 'ACTIVE',
  isDefault: true,
  description: 'Дефолтный общий тариф на 2026 год.',
};
const TARIFF_INDIVIDUAL = {
  name: 'Льготный тариф 2026',
  amount: '2500.00',
  validFrom: '2026-01-01',
  validTo: null,
  status: 'ACTIVE',
  isDefault: false,
  description: 'Индивидуальный льготный тариф (ТЗ §9.2).',
  student: 'Кузнецов Артём',
};

/** Начисления за декабрь 2026: AUTO для активных заселений + ручное. */
const MANUAL_CHARGE = {
  student: 'Сидорова Анна',
  amount: '800.00',
  reason: 'Дополнительные коммунальные услуги (тест)',
};

/** Платежи: полная оплата и частичная (ТЗ §9.4). */
const PAYMENTS = [
  {
    student: 'Иванов Иван',
    amount: '3500.00',
    paymentDate: '2026-12-10',
    method: 'CASH',
    description: 'Оплата за декабрь 2026 (тест)',
    allocate: 'full', // распределить полностью на AUTO-начисление
  },
  {
    student: 'Петров Пётр',
    amount: '1000.00',
    paymentDate: '2026-12-15',
    method: 'BANK_TRANSFER',
    description: 'Частичная оплата за декабрь 2026 (тест)',
    allocate: 'full', // 1000 из 3500 — частичная оплата
  },
];

const ADJUSTMENT = {
  student: 'Сидорова Анна',
  type: 'CHARGE_CORRECTION',
  amount: '100.00',
  reason: 'Скидка по договору (тест)',
  adjustmentDate: '2026-12-15',
};

const prisma = new PrismaClient();

const created = [];
const skipped = [];

/** Естественный ключ → создать, если нет; ничего не перезаписывать. */
async function ensure(label, find, create) {
  const existing = await find();
  if (existing) {
    skipped.push(label);
    return existing;
  }
  const row = await create();
  created.push(label);
  return row;
}

/**
 * Заполнение пустых (NULL) полей: значение применяется только там, где данных
 * нет, — введённые пользователем значения не затираются и не удаляются.
 */
async function fillMissing(label, row, update, values) {
  const patch = {};
  for (const [key, value] of Object.entries(values)) {
    if (row[key] == null) patch[key] = value;
  }
  if (Object.keys(patch).length === 0) {
    skipped.push(label);
    return row;
  }
  const updated = await update(patch);
  created.push(`${label} [${Object.keys(patch).join(', ')}]`);
  return updated;
}

function day(value) {
  return value ? new Date(`${value}T00:00:00.000Z`) : null;
}

async function main() {
  const dbName = new URL(process.env.DATABASE_URL).pathname.replace(/^\//, '');
  console.log(`База: ${dbName} (NODE_ENV=${process.env.NODE_ENV || 'dev'})`);

  // Роли — как в prisma/seed.mjs, но без обновления существующих
  for (const role of [
    { code: 'ADMIN', name: 'Администратор', description: 'Полный доступ: пользователи, настройки, отчёты, финансы' },
    { code: 'COMMANDANT', name: 'Комендант', description: 'Оперативная работа: студенты, заселение, начисления, платежи' },
  ]) {
    await ensure(`роль ${role.code}`, () => prisma.role.findUnique({ where: { code: role.code } }), () =>
      prisma.role.create({ data: role }),
    );
  }

  // ---------- Иерархия: общежитие → корпуса → этажи → комнаты ----------

  const dormitory = await ensure(
    `общежитие «${DORMITORY_NAME}»`,
    () => prisma.dormitory.findUnique({ where: { name: DORMITORY_NAME } }),
    () =>
      prisma.dormitory.create({
        data: { name: DORMITORY_NAME, ...FILL.dormitory },
      }),
  );
  await fillMissing(
    `описание общежития «${DORMITORY_NAME}»`,
    dormitory,
    (patch) => prisma.dormitory.update({ where: { id: dormitory.id }, data: patch }),
    FILL.dormitory,
  );

  const buildingA = await ensure(
    `корпус «${BUILDING_A_NAME}»`,
    () =>
      prisma.building.findUnique({
        where: { dormitoryId_name: { dormitoryId: dormitory.id, name: BUILDING_A_NAME } },
      }),
    () =>
      prisma.building.create({
        data: { dormitoryId: dormitory.id, name: BUILDING_A_NAME, ...FILL.buildingA },
      }),
  );
  await fillMissing(
    `описание корпуса «${BUILDING_A_NAME}»`,
    buildingA,
    (patch) => prisma.building.update({ where: { id: buildingA.id }, data: patch }),
    FILL.buildingA,
  );

  const floorA1 = await ensure(
    `этаж ${FLOOR_A1_NUMBER} (корпус А)`,
    () =>
      prisma.floor.findUnique({
        where: { buildingId_floorNumber: { buildingId: buildingA.id, floorNumber: FLOOR_A1_NUMBER } },
      }),
    () =>
      prisma.floor.create({
        data: {
          buildingId: buildingA.id,
          floorNumber: FLOOR_A1_NUMBER,
          name: FILL.floorName(FLOOR_A1_NUMBER),
        },
      }),
  );
  await fillMissing(
    `название этажа ${FLOOR_A1_NUMBER} (корпус А)`,
    floorA1,
    (patch) => prisma.floor.update({ where: { id: floorA1.id }, data: patch }),
    { name: FILL.floorName(FLOOR_A1_NUMBER) },
  );

  const roomByNumber = new Map();
  for (const [number, capacity, roomType, description] of ROOMS_A1) {
    const room = await ensure(
      `комната ${number}`,
      () =>
        prisma.room.findUnique({
          where: { floorId_number: { floorId: floorA1.id, number } },
        }),
      () =>
        prisma.room.create({
          data: { floorId: floorA1.id, number, capacity, roomType, description },
        }),
    );
    roomByNumber.set(number, room);
    await fillMissing(
      `типы/описание комнаты ${number}`,
      room,
      (patch) => prisma.room.update({ where: { id: room.id }, data: patch }),
      { roomType, description },
    );
  }

  const floorA2 = await ensure(
    `этаж ${FLOOR_A2_NUMBER} (корпус А)`,
    () =>
      prisma.floor.findUnique({
        where: { buildingId_floorNumber: { buildingId: buildingA.id, floorNumber: FLOOR_A2_NUMBER } },
      }),
    () =>
      prisma.floor.create({
        data: {
          buildingId: buildingA.id,
          floorNumber: FLOOR_A2_NUMBER,
          name: FILL.floorName(FLOOR_A2_NUMBER),
          description: 'Второй этаж: комнаты повышенной вместимости.',
        },
      }),
  );
  for (const [number, capacity, roomType, description, condition] of ROOMS_A2) {
    const room = await ensure(
      `комната ${number}`,
      () =>
        prisma.room.findUnique({
          where: { floorId_number: { floorId: floorA2.id, number } },
        }),
      () =>
        prisma.room.create({
          data: {
            floorId: floorA2.id,
            number,
            capacity,
            roomType,
            description,
            condition: condition ?? 'AVAILABLE',
          },
        }),
    );
    roomByNumber.set(number, room);
  }

  const buildingB = await ensure(
    `корпус «${BUILDING_B_NAME}»`,
    () =>
      prisma.building.findUnique({
        where: { dormitoryId_name: { dormitoryId: dormitory.id, name: BUILDING_B_NAME } },
      }),
    () =>
      prisma.building.create({
        data: { dormitoryId: dormitory.id, name: BUILDING_B_NAME, ...FILL.buildingB },
      }),
  );
  const floorB1 = await ensure(
    `этаж ${FLOOR_B1_NUMBER} (корпус Б)`,
    () =>
      prisma.floor.findUnique({
        where: { buildingId_floorNumber: { buildingId: buildingB.id, floorNumber: FLOOR_B1_NUMBER } },
      }),
    () =>
      prisma.floor.create({
        data: {
          buildingId: buildingB.id,
          floorNumber: FLOOR_B1_NUMBER,
          name: FILL.floorName(FLOOR_B1_NUMBER),
          description: 'Первый этаж нового корпуса.',
        },
      }),
  );
  for (const [number, capacity, roomType, description, condition] of ROOMS_B1) {
    const room = await ensure(
      `комната ${number} (корпус Б)`,
      () =>
        prisma.room.findUnique({
          where: { floorId_number: { floorId: floorB1.id, number } },
        }),
      () =>
        prisma.room.create({
          data: {
            floorId: floorB1.id,
            number,
            capacity,
            roomType,
            description,
            condition: condition ?? 'AVAILABLE',
          },
        }),
    );
    roomByNumber.set(number, room);
  }

  // ---------- Студенты ----------

  const studentByName = new Map();
  for (const student of STUDENTS) {
    const key = `${student.lastName} ${student.firstName}`;
    const row = await ensure(
      `студент ${key}`,
      () =>
        prisma.student.findFirst({
          where: { lastName: student.lastName, firstName: student.firstName },
        }),
      () =>
        prisma.student.create({
          data: {
            ...student,
            status: 'ACTIVE',
            studentGroup: STUDENT_GROUP,
          },
        }),
    );
    studentByName.set(key, row);
  }

  for (const student of RICH_STUDENTS) {
    const key = `${student.lastName} ${student.firstName}`;
    const { birthDate, ...rest } = student;
    const row = await ensure(
      `студент ${key}`,
      () =>
        prisma.student.findFirst({
          where: { lastName: student.lastName, firstName: student.firstName },
        }),
      () =>
        prisma.student.create({
          data: {
            ...rest,
            status: student.status ?? 'ACTIVE',
            birthDate: day(birthDate),
          },
        }),
    );
    studentByName.set(key, row);
  }

  // Учётная запись коменданта: только при полном отсутствии, без смены пароля
  const komendant = await ensure(
    `пользователь ${KOMENDANT_USERNAME}`,
    () => prisma.user.findUnique({ where: { username: KOMENDANT_USERNAME } }),
    async () => {
      const role = await prisma.role.findUnique({ where: { code: 'COMMANDANT' } });
      if (!role) throw new Error('Роль COMMANDANT не найдена — сначала выполните npm run db:seed.');
      return prisma.user.create({
        data: {
          username: KOMENDANT_USERNAME,
          passwordHash: await hash(KOMENDANT_PASSWORD, BCRYPT_ROUNDS),
          fullName: 'Комендант (тестовый)',
          roleId: role.id,
        },
      });
    },
  );

  const creator =
    komendant ??
    (await prisma.user.findFirst({
      where: { role: { code: 'ADMIN' } },
      orderBy: { createdAt: 'asc' },
    }));
  if (!creator) {
    throw new Error('Нет пользователя для createdBy — сначала выполните npm run db:seed.');
  }

  // ---------- Заселения (ТЗ §8): активные и завершённые ----------

  for (const item of ACCOMMODATIONS) {
    const student = studentByName.get(item.student);
    const room = roomByNumber.get(item.room);
    if (!student || !room) {
      throw new Error(`Не найдены данные для заселения: ${item.student} → комната ${item.room}`);
    }
    await ensure(
      `заселение ${item.student} (${item.status}, ${item.checkIn})`,
      () =>
        prisma.accommodation.findFirst({
          where: { studentId: student.id, checkInDate: day(item.checkIn) },
        }),
      () =>
        prisma.accommodation.create({
          data: {
            studentId: student.id,
            roomId: room.id,
            checkInDate: day(item.checkIn),
            checkOutDate: day(item.checkOut),
            status: item.status,
            createdBy: creator.id,
          },
        }),
    );
  }

  // ---------- Финансы (ТЗ §9, модуль Э7–Э8) ----------

  const periodNov = await ensure(
    'финансовый период 2026-11 (закрыт)',
    () => prisma.financePeriod.findUnique({ where: { year_month: { year: 2026, month: 11 } } }),
    () =>
      prisma.financePeriod.create({
        data: {
          year: 2026,
          month: 11,
          status: 'CLOSED',
          closedBy: creator.id,
          closedAt: new Date('2026-12-01T09:00:00.000Z'),
        },
      }),
  );
  void periodNov;

  const periodDec = await ensure(
    'финансовый период 2026-12 (открыт)',
    () => prisma.financePeriod.findUnique({ where: { year_month: { year: 2026, month: 12 } } }),
    () => prisma.financePeriod.create({ data: { year: 2026, month: 12, status: 'OPEN' } }),
  );

  const tariffHistorical = await ensure(
    `тариф «${TARIFF_HISTORICAL.name}»`,
    () => prisma.tariff.findFirst({ where: { name: TARIFF_HISTORICAL.name } }),
    () =>
      prisma.tariff.create({
        data: {
          ...TARIFF_HISTORICAL,
          validFrom: day(TARIFF_HISTORICAL.validFrom),
          validTo: day(TARIFF_HISTORICAL.validTo),
        },
      }),
  );
  void tariffHistorical;

  const tariffDefault = await ensure(
    `тариф «${TARIFF_DEFAULT.name}»`,
    () => prisma.tariff.findFirst({ where: { name: TARIFF_DEFAULT.name } }),
    () =>
      prisma.tariff.create({
        data: {
          ...TARIFF_DEFAULT,
          validFrom: day(TARIFF_DEFAULT.validFrom),
          validTo: null,
        },
      }),
  );

  const individualOwner = studentByName.get(TARIFF_INDIVIDUAL.student);
  if (individualOwner) {
    await ensure(
      `тариф «${TARIFF_INDIVIDUAL.name}» (${TARIFF_INDIVIDUAL.student})`,
      () => prisma.tariff.findFirst({ where: { name: TARIFF_INDIVIDUAL.name } }),
      () =>
        prisma.tariff.create({
          data: {
            name: TARIFF_INDIVIDUAL.name,
            amount: TARIFF_INDIVIDUAL.amount,
            validFrom: day(TARIFF_INDIVIDUAL.validFrom),
            validTo: null,
            status: TARIFF_INDIVIDUAL.status,
            isDefault: TARIFF_INDIVIDUAL.isDefault,
            description: TARIFF_INDIVIDUAL.description,
            studentId: individualOwner.id,
          },
        }),
    );
  }

  // Начисления декабря: AUTO по активным заселениям (как генерация Э8)
  const activeAccommodations = await prisma.accommodation.findMany({
    where: { status: 'ACTIVE' },
    include: { student: { select: { id: true, lastName: true, firstName: true } } },
  });
  for (const accommodation of activeAccommodations) {
    await ensure(
      `AUTO-начисление ${accommodation.student.lastName} (2026-12)`,
      () =>
        prisma.charge.findFirst({
          where: {
            accommodationId: accommodation.id,
            financePeriodId: periodDec.id,
            type: 'AUTO',
          },
        }),
      () =>
        prisma.charge.create({
          data: {
            accommodationId: accommodation.id,
            studentId: accommodation.student.id,
            financePeriodId: periodDec.id,
            type: 'AUTO',
            status: 'ACTIVE',
            amount: TARIFF_DEFAULT.amount,
            tariffId: tariffDefault.id,
            tariffNameSnapshot: TARIFF_DEFAULT.name,
            tariffAmountSnapshot: TARIFF_DEFAULT.amount,
            periodStart: day('2026-12-01'),
            periodEnd: day('2026-12-31'),
            createdBy: creator.id,
          },
        }),
    );
  }

  const manualStudent = studentByName.get(MANUAL_CHARGE.student);
  let manualCharge = null;
  if (manualStudent) {
    manualCharge = await ensure(
      `ручное начисление ${MANUAL_CHARGE.student} (2026-12)`,
      () =>
        prisma.charge.findFirst({
          where: {
            studentId: manualStudent.id,
            financePeriodId: periodDec.id,
            type: 'MANUAL',
            reason: MANUAL_CHARGE.reason,
          },
        }),
      () =>
        prisma.charge.create({
          data: {
            accommodationId:
              activeAccommodations.find((a) => a.studentId === manualStudent.id)?.id ??
              activeAccommodations[0]?.id,
            studentId: manualStudent.id,
            financePeriodId: periodDec.id,
            type: 'MANUAL',
            status: 'ACTIVE',
            amount: MANUAL_CHARGE.amount,
            tariffId: null,
            // Снимок — как в ChargesService.createInTx (ручное без тарифа)
            tariffNameSnapshot: 'Ручное начисление',
            tariffAmountSnapshot: MANUAL_CHARGE.amount,
            periodStart: day('2026-12-01'),
            periodEnd: day('2026-12-31'),
            reason: MANUAL_CHARGE.reason,
            createdBy: creator.id,
          },
        }),
    );
    if (!manualCharge) manualCharge = null;
  }

  // Платежи и распределения (частичная оплата — ТЗ §9.4)
  for (const spec of PAYMENTS) {
    const student = studentByName.get(spec.student);
    if (!student) continue;
    const payment = await ensure(
      `платёж ${spec.student} (${spec.amount})`,
      () =>
        prisma.payment.findFirst({
          where: {
            studentId: student.id,
            financePeriodId: periodDec.id,
            amount: spec.amount,
            paymentDate: day(spec.paymentDate),
          },
        }),
      () =>
        prisma.payment.create({
          data: {
            studentId: student.id,
            financePeriodId: periodDec.id,
            amount: spec.amount,
            paymentDate: day(spec.paymentDate),
            method: spec.method,
            relatedPeriodStart: day('2026-12-01'),
            description: spec.description,
            status: 'POSTED',
            createdBy: creator.id,
          },
        }),
    );

    if (spec.allocate === 'full') {
      const charge = await prisma.charge.findFirst({
        where: { studentId: student.id, financePeriodId: periodDec.id, type: 'AUTO' },
      });
      if (charge) {
        await ensure(
          `распределение ${spec.student} (${spec.amount})`,
          () =>
            prisma.paymentAllocation.findFirst({
              where: { paymentId: payment.id, chargeId: charge.id },
            }),
          () =>
            prisma.paymentAllocation.create({
              data: {
                paymentId: payment.id,
                chargeId: charge.id,
                studentId: student.id,
                amount: spec.amount,
                status: 'ACTIVE',
              },
            }),
        );
      }
    }
  }

  // Корректировка начисления (ТЗ §9.2 «Корректировка начисления»)
  if (manualCharge) {
    await ensure(
      `корректировка ${ADJUSTMENT.student} (${ADJUSTMENT.amount})`,
      () =>
        prisma.financialAdjustment.findFirst({
          where: { type: ADJUSTMENT.type, chargeId: manualCharge.id, reason: ADJUSTMENT.reason },
        }),
      () =>
        prisma.financialAdjustment.create({
          data: {
            type: ADJUSTMENT.type,
            studentId: manualCharge.studentId,
            financePeriodId: periodDec.id,
            chargeId: manualCharge.id,
            paymentId: null,
            amount: ADJUSTMENT.amount,
            reason: ADJUSTMENT.reason,
            adjustmentDate: day(ADJUSTMENT.adjustmentDate),
            createdBy: creator.id,
          },
        }),
    );
  }

  console.log(`Создано (${created.length}): ${created.join(', ') || '—'}`);
  console.log(`Уже было (${skipped.length}): ${skipped.join(', ') || '—'}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
