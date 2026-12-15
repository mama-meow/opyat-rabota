import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type Student, type StudentStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors } from '../../database/db-errors';
import { withTransaction } from '../../database/transactions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  FinancialHistory,
  FinancialHistoryItem,
  PageMeta,
  StudentAccommodationItem,
  StudentCard,
  StudentChargeItem,
  StudentListItem,
  StudentPaymentItem,
  StudentView,
} from '../../../shared/types/students';
import type { ListStudentsQueryDto } from './dto/list-students.query';
import type { CreateStudentDto } from './dto/create-student.dto';
import type { UpdateStudentDto } from './dto/update-student.dto';
import {
  adjustmentDebtEffect,
  assertPatchAllowed,
  computeFinancialSummary,
  roomRefFromAccommodation,
  toCents,
  toIsoDate,
  toStudentView,
} from './student-view';

/** Снимки изменений для AuditLog (JSON-совместимые типы). */
type JsonSnapshot = { [key: string]: string | number | boolean | null | undefined };

type StudentWhereInput = Prisma.StudentWhereInput;

type ActiveAccommodation = Prisma.AccommodationGetPayload<{
  include: { room: { include: { floor: { include: { building: true } } } } };
}>;

/** Статусы фильтра (API §14: `status=ACTIVE,ARCHIVED`). */
const VALID_STATUSES = new Set(['ACTIVE', 'ARCHIVED']);

/** Белые списки сортировки (API §15). */
const SORTABLE_FIELDS = new Set([
  'lastName',
  'firstName',
  'studentGroup',
  'createdAt',
  'status',
  'birthDate',
]);

const ADJUSTMENT_LABELS: Record<string, string> = {
  CHARGE_CORRECTION: 'Корректировка начисления',
  PAYMENT_CANCELLATION: 'Отмена платежа',
  REFUND: 'Возврат',
  WRITE_OFF: 'Списание',
  PAYMENT_REALLOCATION: 'Перераспределение',
};

function filterValue(query: ListStudentsQueryDto, key: 'status' | 'living' | 'buildingId'): string | undefined {
  const flat = query[`filter[${key}]`];
  if (flat !== undefined) return flat;
  return query.filter?.[key];
}

/** Пустая строка → null (опциональные поля). */
function normalizeOptional<T extends object>(dto: T): T {
  const out: Record<string, unknown> = { ...(dto as Record<string, unknown>) };
  for (const [key, value] of Object.entries(out)) {
    if (value === '') out[key] = null;
  }
  return out as T;
}

/** Проверка диапазона даты рождения (400; БД- CHECK — последний рубеж). */
function assertBirthDateValid(birthDate: string | undefined): void {
  if (!birthDate) return;
  const today = new Date();
  const todayIso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (birthDate > todayIso) {
    throw new BadRequestException('Дата рождения не может быть в будущем.');
  }
  if (birthDate < '1900-01-01') {
    throw new BadRequestException('Слишком ранняя дата рождения.');
  }
}

/** Разбор `sort=field:asc|desc` с белым списком полей. */
function parseSort(
  raw: string | undefined,
): Prisma.StudentOrderByWithRelationInput[] {
  if (!raw) return [{ lastName: 'asc' }, { firstName: 'asc' }];
  const [field, dirRaw] = raw.split(':');
  const dir = (dirRaw ?? 'asc').toLowerCase();
  if (!SORTABLE_FIELDS.has(field) || (dir !== 'asc' && dir !== 'desc')) {
    throw new BadRequestException(
      `Некорректная сортировка. Допустимые поля: ${[...SORTABLE_FIELDS].join(', ')}; направление: asc|desc.`,
    );
  }
  const direction = dir === 'desc' ? 'desc' : 'asc';
  if (field === 'lastName') {
    return [{ lastName: direction }, { firstName: direction }];
  }
  return [{ [field]: direction } as Prisma.StudentOrderByWithRelationInput];
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Модуль «Студенты» (API §16.3, ТЗ §6, этап Э4).
 * Решения: белый список PATCH для COMMANDANT (R-D-39), архив только ADMIN
 * и запрет архива при активном заселении (R-D-40), без DELETE (R-D-41),
 * документы — upload только ADMIN (R-D-43), поиск по номеру комнаты (R-D-44).
 */
@Injectable()
export class StudentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /students — пагинация, search (вкл. номер комнаты), фильтры, сортировка. */
  async list(query: ListStudentsQueryDto): Promise<{
    data: StudentListItem[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: StudentWhereInput = {};

    const statusRaw = filterValue(query, 'status');
    if (statusRaw !== undefined && statusRaw !== '') {
      const parts = statusRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0 || parts.some((p) => !VALID_STATUSES.has(p))) {
        throw new BadRequestException('Некорректный фильтр статуса: ожидается ACTIVE или ARCHIVED.');
      }
      where.status =
        parts.length === 1 ? (parts[0] as StudentStatus) : { in: parts as StudentStatus[] };
    }

    // Общие условия по активному проживанию (living + buildingId).
    const accSome: Prisma.AccommodationWhereInput = {};
    let useAccSome = false;
    const living = filterValue(query, 'living');
    if (living === 'current') {
      accSome.status = 'ACTIVE';
      useAccSome = true;
    } else if (living === 'none') {
      where.NOT = { accommodations: { some: { status: 'ACTIVE' } } };
    } else if (living !== undefined && living !== '') {
      throw new BadRequestException('Некорректный фильтр проживания: ожидается current или none.');
    }

    const buildingId = filterValue(query, 'buildingId');
    if (buildingId !== undefined && buildingId !== '') {
      if (!UUID_RE.test(buildingId)) {
        throw new BadRequestException('Некорректный идентификатор корпуса.');
      }
      accSome.room = { floor: { buildingId } };
      useAccSome = true;
    }
    if (useAccSome) where.accommodations = { some: accSome };

    const search = query.search?.trim();
    if (search) {
      const contains = { contains: search, mode: 'insensitive' as const };
      where.OR = [
        { lastName: contains },
        { firstName: contains },
        { middleName: contains },
        { phone: contains },
        { documentNumber: contains },
        { studentGroup: contains },
        // Поиск по номеру комнаты (R-D-44, ТЗ §6.2)
        { accommodations: { some: { status: 'ACTIVE', room: { number: contains } } } },
      ];
    }

    const orderBy = parseSort(query.sort);

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.student.count({ where }),
      this.prisma.student.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
      }),
    ]);

    const roomByStudent = await this.activeRoomsFor(rows.map((s) => s.id));
    const data: StudentListItem[] = rows.map((student) => ({
      ...toStudentView(student),
      currentRoom: roomByStudent.get(student.id) ?? null,
    }));

    return {
      data,
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** POST /students — 201 (ADMIN и COMMANDANT, ТЗ §5.2). */
  async create(dto: CreateStudentDto, actor: AuthUser): Promise<{ data: StudentListItem }> {
    assertBirthDateValid(dto.birthDate);
    const normalized = normalizeOptional(dto);

    const student = await withDbErrors(() =>
      this.prisma.student.create({
        data: {
          lastName: normalized.lastName,
          firstName: normalized.firstName,
          middleName: normalized.middleName ?? null,
          birthDate: normalized.birthDate ? new Date(`${normalized.birthDate}T00:00:00.000Z`) : null,
          gender: normalized.gender ?? null,
          phone: normalized.phone ?? null,
          registrationAddress: normalized.registrationAddress ?? null,
          educationalInstitution: normalized.educationalInstitution ?? null,
          faculty: normalized.faculty ?? null,
          specialty: normalized.specialty ?? null,
          studentGroup: normalized.studentGroup ?? null,
          documentType: normalized.documentType ?? null,
          documentNumber: normalized.documentNumber ?? null,
          note: normalized.note ?? null,
        },
      }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'STUDENT_CREATE',
      entityType: 'Student',
      entityId: student.id,
      newValues: {
        lastName: student.lastName,
        firstName: student.firstName,
        studentGroup: student.studentGroup,
        status: student.status,
      },
      description: 'Создание студента',
    });

    return { data: { ...toStudentView(student), currentRoom: null } };
  }

  /** GET /students/:id — карточка: текущая комната + финсводка + счётчики. */
  async get(id: string): Promise<{ data: StudentCard }> {
    const student = await this.prisma.student.findUnique({ where: { id } });
    if (!student) throw new NotFoundException('Студент не найден.');

    const active = await this.activeAccommodation(id);
    const [charges, payments, adjustments, accommodationsCount, documentsCount] =
      await this.prisma.$transaction([
        this.prisma.charge.findMany({ where: { studentId: id } }),
        this.prisma.payment.findMany({ where: { studentId: id } }),
        this.prisma.financialAdjustment.findMany({ where: { studentId: id } }),
        this.prisma.accommodation.count({ where: { studentId: id } }),
        this.prisma.studentDocument.count({ where: { studentId: id } }),
      ]);

    const summary = computeFinancialSummary(charges, payments, adjustments);

    return {
      data: {
        ...toStudentView(student),
        currentRoom: active ? roomRefFromAccommodation(active) : null,
        financialSummary: summary,
        counts: {
          accommodations: accommodationsCount,
          documents: documentsCount,
          charges: charges.length,
          payments: payments.length,
        },
      },
    };
  }

  /**
   * PATCH /students/:id (R-D-39): COMMANDANT — только белый список полей,
   * иначе 403; статус через PATCH не меняется (нет поля в DTO).
   */
  async update(
    id: string,
    dto: UpdateStudentDto,
    actor: AuthUser,
  ): Promise<{ data: StudentListItem }> {
    assertPatchAllowed(actor.role, dto as Record<string, unknown>);

    const provided = Object.entries(dto).filter(([, value]) => value !== undefined);
    if (provided.length === 0) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const target = await this.prisma.student.findUnique({ where: { id } });
    if (!target) throw new NotFoundException('Студент не найден.');

    const normalized = normalizeOptional(dto);
    if (normalized.birthDate !== undefined) {
      assertBirthDateValid(normalized.birthDate);
    }

    const previousValues: JsonSnapshot = {};
    const newValues: JsonSnapshot = {};
    const data: Prisma.StudentUpdateInput = {};
    const updatable = [
      'lastName',
      'firstName',
      'middleName',
      'birthDate',
      'gender',
      'phone',
      'registrationAddress',
      'educationalInstitution',
      'faculty',
      'specialty',
      'studentGroup',
      'documentType',
      'documentNumber',
      'note',
    ] as const;

    for (const field of updatable) {
      const value = normalized[field];
      if (value === undefined) continue;
      if (field === 'birthDate') {
        previousValues.birthDate = target.birthDate ? toIsoDate(target.birthDate) : null;
        newValues.birthDate = value;
        data.birthDate = value ? new Date(`${value}T00:00:00.000Z`) : null;
        continue;
      }
      previousValues[field] = target[field];
      newValues[field] = value;
      data[field] = value;
    }

    const updated = await withDbErrors(() =>
      this.prisma.student.update({ where: { id }, data }),
    );

    await this.audit.log({
      userId: actor.id,
      action: 'STUDENT_UPDATE',
      entityType: 'Student',
      entityId: id,
      previousValues,
      newValues,
      description: `Изменение студента${actor.role === 'COMMANDANT' ? ' (комендант)' : ''}`,
    });

    const active = await this.activeAccommodation(id);
    return {
      data: { ...toStudentView(updated), currentRoom: active ? roomRefFromAccommodation(active) : null },
    };
  }

  /**
   * POST /students/:id/archive — только ADMIN (R-D-40): активное заселение
   * → 409 без изменения статуса; проверка и изменение — в одной транзакции.
   */
  async archive(id: string, actor: AuthUser): Promise<{ data: StudentView }> {
    return withTransaction(this.prisma, async (tx) => {
      const student = await tx.student.findUnique({ where: { id } });
      if (!student) throw new NotFoundException('Студент не найден.');
      if (student.status === 'ARCHIVED') {
        throw new ConflictException('Студент уже в архиве.');
      }

      const active = await tx.accommodation.findFirst({
        where: { studentId: id, status: 'ACTIVE' },
        select: { id: true },
      });
      if (active) {
        throw new ConflictException(
          'Нельзя архивировать: у студента есть активное заселение. Сначала выполните выселение.',
        );
      }

      const updated = await tx.student.update({
        where: { id },
        data: { status: 'ARCHIVED' },
      });

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'STUDENT_ARCHIVE',
        entityType: 'Student',
        entityId: id,
        previousValues: { status: student.status },
        newValues: { status: updated.status },
        description: 'Архивация студента',
      });

      return { data: toStudentView(updated) };
    });
  }

  /** POST /students/:id/restore — только ADMIN. */
  async restore(id: string, actor: AuthUser): Promise<{ data: StudentView }> {
    return withTransaction(this.prisma, async (tx) => {
      const student = await tx.student.findUnique({ where: { id } });
      if (!student) throw new NotFoundException('Студент не найден.');
      if (student.status !== 'ARCHIVED') {
        throw new ConflictException('Студент не находится в архиве.');
      }

      const updated = await tx.student.update({
        where: { id },
        data: { status: 'ACTIVE' },
      });

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'STUDENT_RESTORE',
        entityType: 'Student',
        entityId: id,
        previousValues: { status: student.status },
        newValues: { status: updated.status },
        description: 'Восстановление студента из архива',
      });

      return { data: toStudentView(updated) };
    });
  }

  /** GET /students/:id/accommodations — история проживания. */
  async listAccommodations(id: string): Promise<{ data: StudentAccommodationItem[] }> {
    await this.mustExist(id);
    const rows = await this.prisma.accommodation.findMany({
      where: { studentId: id },
      orderBy: [{ checkInDate: 'desc' }, { createdAt: 'desc' }],
      include: { room: { include: { floor: { include: { building: true } } } } },
    });
    return {
      data: rows.map((acc) => ({
        id: acc.id,
        roomId: acc.room.id,
        roomNumber: acc.room.number,
        floorNumber: acc.room.floor.floorNumber,
        buildingId: acc.room.floor.building.id,
        buildingName: acc.room.floor.building.name,
        checkInDate: toIsoDate(acc.checkInDate),
        checkOutDate: acc.checkOutDate ? toIsoDate(acc.checkOutDate) : null,
        status: acc.status,
      })),
    };
  }

  /** GET /students/:id/charges — реальные данные таблицы (пусто до Э7). */
  async listCharges(id: string): Promise<{ data: StudentChargeItem[] }> {
    await this.mustExist(id);
    const rows = await this.prisma.charge.findMany({
      where: { studentId: id },
      orderBy: [{ periodStart: 'desc' }, { createdAt: 'desc' }],
      take: 500,
    });
    return {
      data: rows.map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        amount: row.amount.toFixed(2),
        periodStart: toIsoDate(row.periodStart),
        periodEnd: toIsoDate(row.periodEnd),
        tariffNameSnapshot: row.tariffNameSnapshot,
        reason: row.reason,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  /** GET /students/:id/payments — реальные данные таблицы (пусто до Э7). */
  async listPayments(id: string): Promise<{ data: StudentPaymentItem[] }> {
    await this.mustExist(id);
    const rows = await this.prisma.payment.findMany({
      where: { studentId: id },
      orderBy: [{ paymentDate: 'desc' }, { createdAt: 'desc' }],
      take: 500,
    });
    return {
      data: rows.map((row) => ({
        id: row.id,
        amount: row.amount.toFixed(2),
        paymentDate: toIsoDate(row.paymentDate),
        method: row.method,
        status: row.status,
        description: row.description,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  /**
   * GET /students/:id/financial-history — формула строго по
   * DATABASE_DESIGN §11.4 (уточнение к Э4, без изменений).
   */
  async financialHistory(
    id: string,
    dateFrom?: string,
    dateTo?: string,
  ): Promise<{ data: FinancialHistory }> {
    await this.mustExist(id);
    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw new BadRequestException('dateFrom не может быть позже dateTo.');
    }

    const chargeRange = dateRangeFilter(dateFrom, dateTo, 'periodStart');
    const paymentRange = dateRangeFilter(dateFrom, dateTo, 'paymentDate');
    const adjustmentRange = dateRangeFilter(dateFrom, dateTo, 'adjustmentDate');

    const [charges, payments, adjustments] = await this.prisma.$transaction([
      this.prisma.charge.findMany({
        where: { studentId: id, ...chargeRange },
        orderBy: { periodStart: 'asc' },
      }),
      this.prisma.payment.findMany({
        where: { studentId: id, ...paymentRange },
        orderBy: { paymentDate: 'asc' },
      }),
      this.prisma.financialAdjustment.findMany({
        where: { studentId: id, ...adjustmentRange },
        orderBy: { adjustmentDate: 'asc' },
      }),
    ]);

    const summary = computeFinancialSummary(charges, payments, adjustments);

    const items: FinancialHistoryItem[] = [
      ...charges.map((row) => ({
        kind: 'CHARGE' as const,
        id: row.id,
        date: toIsoDate(row.periodStart),
        amount: row.amount.toFixed(2),
        debtEffect: '+' as const,
        label: row.reason
          ? `Начисление: ${row.tariffNameSnapshot} (${row.reason})`
          : `Начисление: ${row.tariffNameSnapshot}`,
      })),
      ...payments.map((row) => ({
        kind: 'PAYMENT' as const,
        id: row.id,
        date: toIsoDate(row.paymentDate),
        amount: row.amount.toFixed(2),
        debtEffect: '-' as const,
        label: `Платёж (${row.method})`,
      })),
      ...adjustments.map((row) => ({
        kind: 'ADJUSTMENT' as const,
        id: row.id,
        date: toIsoDate(row.adjustmentDate),
        amount: row.amount.toFixed(2),
        debtEffect: adjustmentDebtEffect(row.type),
        label: ADJUSTMENT_LABELS[row.type] ?? row.type,
      })),
    ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

    return {
      data: {
        studentId: id,
        ...summary,
        items,
      },
    };
  }

  // ---------- вспомогательные ----------

  private async mustExist(id: string): Promise<{ id: string }> {
    const student = await this.prisma.student.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
    return student;
  }

  private async activeAccommodation(studentId: string): Promise<ActiveAccommodation | null> {
    return this.prisma.accommodation.findFirst({
      where: { studentId, status: 'ACTIVE' },
      include: { room: { include: { floor: { include: { building: true } } } } },
    });
  }

  /** Активные проживания набора студентов (для колонки «Комната» списка). */
  private async activeRoomsFor(
    studentIds: string[],
  ): Promise<Map<string, ReturnType<typeof roomRefFromAccommodation>>> {
    const map = new Map<string, ReturnType<typeof roomRefFromAccommodation>>();
    if (studentIds.length === 0) return map;
    const rows = await this.prisma.accommodation.findMany({
      where: { studentId: { in: studentIds }, status: 'ACTIVE' },
      include: { room: { include: { floor: { include: { building: true } } } } },
    });
    for (const row of rows) map.set(row.studentId, roomRefFromAccommodation(row));
    return map;
  }
}

/** Фильтр диапазона дат для financial-history (предположение окон — Q-FIN-11). */
function dateRangeFilter(
  dateFrom: string | undefined,
  dateTo: string | undefined,
  field: 'periodStart' | 'paymentDate' | 'adjustmentDate',
): Record<string, { gte?: Date; lte?: Date }> {
  if (!dateFrom && !dateTo) return {};
  const range: { gte?: Date; lte?: Date } = {};
  if (dateFrom) range.gte = new Date(`${dateFrom}T00:00:00.000Z`);
  if (dateTo) range.lte = new Date(`${dateTo}T00:00:00.000Z`);
  return { [field]: range };
}
