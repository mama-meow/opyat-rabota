import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma, type AccommodationStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors, isRoomCapacityExceeded } from '../../database/db-errors';
import { lockRoom, withTransaction, type Tx } from '../../database/transactions';
import { addDaysIso, toIsoDate, todayIso } from '../../common/utils/date';
import { filterValue, parseSortParam } from '../../common/utils/query';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type {
  AccommodationCard,
  AccommodationView,
  PageMeta,
} from '../../../shared/types/accommodations';
import type { CreateAccommodationDto } from './dto/create-accommodation.dto';
import type { CheckOutDto } from './dto/checkout.dto';
import type { RelocateDto } from './dto/relocate.dto';
import type { ListAccommodationsQueryDto } from './dto/list-accommodations.query';
import {
  maxConcurrentOccupancy,
  toAccommodationCard,
  toAccommodationView,
} from './accommodation-view';

/** Белые списки сортировки (API §15, §16.8). */
const SORTABLE_FIELDS = new Set(['checkInDate', 'checkOutDate', 'createdAt', 'status']);

const VALID_STATUSES = new Set(['ACTIVE', 'COMPLETED', 'CANCELLED']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ФИО студента + контекст комнаты для представлений API. */
const ACC_INCLUDE = {
  student: { select: { lastName: true, firstName: true, middleName: true } },
  room: {
    include: { floor: { include: { building: { select: { id: true, name: true } } } } },
  },
} satisfies Prisma.AccommodationInclude;

/** Условие пересечения с периодом `[from, ∞)` (status <> CANCELLED, зеркало EXCLUDE). */
function overlapsOpenPeriod(from: Date): Prisma.AccommodationWhereInput {
  return {
    status: { not: 'CANCELLED' },
    OR: [{ checkOutDate: null }, { checkOutDate: { gte: from } }],
  };
}

/**
 * Модуль «Заселение, выселение и переселение» (API §16.8, ТЗ §8, этап Э6).
 * Порядок проверок заселения — строго ТЗ §8.1 (дата — №8, после вместимости).
 * Все мутации — в одной транзакции с блокировкой строк комнат (`FOR UPDATE`,
 * DATABASE_DESIGN §16) и аудитом внутри транзакции (R-D-38).
 */
@Injectable()
export class AccommodationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---------- чтение ----------

  /** GET /accommodations — история: фильтры статуса/студента/комнаты/корпуса/дат. */
  async list(query: ListAccommodationsQueryDto): Promise<{
    data: AccommodationView[];
    meta: PageMeta;
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where: Prisma.AccommodationWhereInput = {};

    const status = filterValue(query, 'status');
    if (status !== undefined && status !== '') {
      if (!VALID_STATUSES.has(status)) {
        throw new BadRequestException(
          'Некорректный фильтр статуса: ожидается ACTIVE, COMPLETED или CANCELLED.',
        );
      }
      where.status = status as AccommodationStatus;
    }

    const studentId = filterValue(query, 'studentId');
    if (studentId !== undefined && studentId !== '') {
      if (!UUID_RE.test(studentId)) {
        throw new BadRequestException('Некорректный идентификатор студента.');
      }
      where.studentId = studentId;
    }

    const roomId = filterValue(query, 'roomId');
    if (roomId !== undefined && roomId !== '') {
      if (!UUID_RE.test(roomId)) {
        throw new BadRequestException('Некорректный идентификатор комнаты.');
      }
      where.roomId = roomId;
    }

    const buildingId = filterValue(query, 'buildingId');
    if (buildingId !== undefined && buildingId !== '') {
      if (!UUID_RE.test(buildingId)) {
        throw new BadRequestException('Некорректный идентификатор корпуса.');
      }
      where.room = { floor: { buildingId } };
    }

    if (query.dateFrom || query.dateTo) {
      const range: { gte?: Date; lte?: Date } = {};
      if (query.dateFrom) range.gte = new Date(`${query.dateFrom}T00:00:00.000Z`);
      if (query.dateTo) range.lte = new Date(`${query.dateTo}T00:00:00.000Z`);
      where.checkInDate = range;
    }

    const sort = parseSortParam(query.sort, SORTABLE_FIELDS);
    const orderBy: Prisma.AccommodationOrderByWithRelationInput[] = sort
      ? [{ [sort.field]: sort.direction } as Prisma.AccommodationOrderByWithRelationInput]
      : [{ checkInDate: 'desc' }, { createdAt: 'desc' }];

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.accommodation.count({ where }),
      this.prisma.accommodation.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy,
        include: ACC_INCLUDE,
      }),
    ]);

    return {
      data: rows.map(toAccommodationView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** GET /accommodations/:id — карточка записи (те же поля + updatedAt). */
  async get(id: string): Promise<{ data: AccommodationCard }> {
    const row = await this.prisma.accommodation.findUnique({
      where: { id },
      include: ACC_INCLUDE,
    });
    if (!row) throw new NotFoundException('Запись о заселении не найдена.');
    return { data: toAccommodationCard(row) };
  }

  // ---------- мутации ----------

  /**
   * POST /accommodations — заселение, проверки в порядке ТЗ §8.1:
   * 1) студент существует (404) → 2) не архивирован (422) → 3) нет активного
   * заселения (409) → 4) комната существует (404) → 5) не CLOSED (422) →
   * 6) не MAINTENANCE (422) → 7) есть места под `FOR UPDATE` (422) →
   * 8) дата: ≤ сегодня (400, R-D-51) и не пересекается с предыдущим
   * завершённым проживанием (409, R-D-55).
   */
  async checkIn(
    dto: CreateAccommodationDto,
    actor: AuthUser,
  ): Promise<{ data: AccommodationView }> {
    // 1) студент существует
    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true, status: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');

    // 2) не архивирован (R-D-30: COMMANDANT не обходит запрет)
    if (student.status === 'ARCHIVED') {
      throw new UnprocessableEntityException('Студент в архиве: заселение запрещено.');
    }

    // 3) нет активного заселения (последний рубеж — частичный UNIQUE)
    const active = await this.prisma.accommodation.findFirst({
      where: { studentId: dto.studentId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (active) {
      throw new ConflictException('У студента уже есть активное заселение.');
    }

    // 4) комната существует
    const room = await this.prisma.room.findUnique({ where: { id: dto.roomId } });
    if (!room) throw new NotFoundException('Комната не найдена.');

    // 5) не закрыта
    if (room.condition === 'CLOSED') {
      throw new UnprocessableEntityException('Комната закрыта: заселение невозможно.');
    }

    // 6) не на ремонте
    if (room.condition === 'MAINTENANCE') {
      throw new UnprocessableEntityException('Комната на ремонте: заселение невозможно.');
    }

    const checkInDate = new Date(`${dto.checkInDate}T00:00:00.000Z`);

    return this.inCapacityTx(async (tx) => {
      // 7) вместимость: блокировка строки комнаты + подсчёт периодов <> CANCELLED
      await lockRoom(tx, dto.roomId);
      const current = await tx.room.findUnique({
        where: { id: dto.roomId },
        select: { capacity: true },
      });
      const overlapping = await tx.accommodation.findMany({
        where: { roomId: dto.roomId, ...overlapsOpenPeriod(checkInDate) },
        select: { checkInDate: true, checkOutDate: true },
      });
      const needed = maxConcurrentOccupancy(overlapping, checkInDate) + 1;
      if (needed > (current?.capacity ?? room.capacity)) {
        throw new UnprocessableEntityException('В комнате нет свободных мест.');
      }

      // 8) дата заселения: ≤ сегодня (R-D-51)
      if (dto.checkInDate > todayIso()) {
        throw new BadRequestException('Дата заселения не может быть в будущем.');
      }

      // 8) период не пересекается с предыдущим проживанием (R-D-55)
      const clash = await tx.accommodation.findFirst({
        where: { studentId: dto.studentId, ...overlapsOpenPeriod(checkInDate) },
        select: { id: true, status: true },
      });
      if (clash) {
        if (clash.status === 'ACTIVE') {
          throw new ConflictException('У студента уже есть активное заселение.');
        }
        throw new ConflictException(
          'Дата заселения пересекается с предыдущим проживанием студента.',
        );
      }

      const created = await withDbErrors(() =>
        tx.accommodation.create({
          data: {
            studentId: dto.studentId,
            roomId: dto.roomId,
            checkInDate,
            status: 'ACTIVE',
            createdBy: actor.id,
          },
          include: ACC_INCLUDE,
        }),
      );

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'ACCOMMODATION_CHECK_IN',
        entityType: 'Accommodation',
        entityId: created.id,
        newValues: {
          studentId: dto.studentId,
          roomId: dto.roomId,
          checkInDate: dto.checkInDate,
          status: 'ACTIVE',
        },
        description: 'Заселение',
      });

      return { data: toAccommodationView(created) };
    });
  }

  /**
   * POST /accommodations/:id/checkout — выселение (ТЗ §8.2, §18.2):
   * ACTIVE → COMPLETED + checkOutDate; дата любая ≥ checkInDate (R-D-52),
   * без причины (R-D-53); запись не удаляется, занятость считается заново.
   */
  async checkOut(
    id: string,
    dto: CheckOutDto,
    actor: AuthUser,
  ): Promise<{ data: AccommodationView }> {
    return withTransaction(this.prisma, async (tx) => {
      const acc = await tx.accommodation.findUnique({ where: { id }, include: ACC_INCLUDE });
      if (!acc) throw new NotFoundException('Запись о заселении не найдена.');
      if (acc.status !== 'ACTIVE') {
        throw new UnprocessableEntityException('Запись не активна: выселение невозможно.');
      }
      if (dto.checkOutDate < toIsoDate(acc.checkInDate)) {
        throw new BadRequestException('Дата выселения не может быть раньше даты заселения.');
      }

      const checkOutDate = new Date(`${dto.checkOutDate}T00:00:00.000Z`);
      const result = await tx.accommodation.updateMany({
        where: { id, status: 'ACTIVE' },
        data: { status: 'COMPLETED', checkOutDate },
      });
      if (result.count === 0) {
        throw new UnprocessableEntityException('Запись уже не активна: выселение невозможно.');
      }

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'ACCOMMODATION_CHECK_OUT',
        entityType: 'Accommodation',
        entityId: id,
        previousValues: { status: 'ACTIVE', checkOutDate: null },
        newValues: { status: 'COMPLETED', checkOutDate: dto.checkOutDate },
        description: 'Выселение',
      });

      return { data: toAccommodationView({ ...acc, status: 'COMPLETED', checkOutDate }) };
    });
  }

  /**
   * POST /accommodations/relocate — переселение (ТЗ §8.3, §18.3, R-D-55):
   * одна транзакция: завершение старой записи (`checkOutDate = D − 1`) +
   * check-in новой (`checkInDate = D`), обе остаются в истории; блокировка
   * обеих комнат в фиксированном порядке (анти-deadlock).
   */
  async relocate(
    dto: RelocateDto,
    actor: AuthUser,
  ): Promise<{ data: AccommodationView }> {
    // 1) студент существует → 404; активное проживание → 422
    const student = await this.prisma.student.findUnique({
      where: { id: dto.studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
    const active = await this.prisma.accommodation.findFirst({
      where: { studentId: dto.studentId, status: 'ACTIVE' },
      include: ACC_INCLUDE,
    });
    if (!active) {
      throw new UnprocessableEntityException('У студента нет активного проживания.');
    }

    // 2) новая комната ≠ текущей
    if (dto.newRoomId === active.roomId) {
      throw new BadRequestException('Новая комната совпадает с текущей.');
    }

    return this.inCapacityTx(async (tx) => {
      const exists = await tx.room.findUnique({
        where: { id: dto.newRoomId },
        select: { id: true },
      });
      if (!exists) throw new NotFoundException('Комната не найдена.');

      // 3) фиксированный порядок блокировок обеих комнат (анти-deadlock)
      const [firstRoomId, secondRoomId] = [active.roomId, dto.newRoomId].sort();
      await lockRoom(tx, firstRoomId);
      await lockRoom(tx, secondRoomId);

      const newRoom = await tx.room.findUnique({ where: { id: dto.newRoomId } });
      if (!newRoom) throw new NotFoundException('Комната не найдена.');
      if (newRoom.condition === 'CLOSED') {
        throw new UnprocessableEntityException('Комната закрыта: переселение невозможно.');
      }
      if (newRoom.condition === 'MAINTENANCE') {
        throw new UnprocessableEntityException('Комната на ремонте: переселение невозможно.');
      }

      const date = new Date(`${dto.date}T00:00:00.000Z`);

      // вместимость новой комнаты на дату D
      const overlapping = await tx.accommodation.findMany({
        where: { roomId: dto.newRoomId, ...overlapsOpenPeriod(date) },
        select: { checkInDate: true, checkOutDate: true },
      });
      if (maxConcurrentOccupancy(overlapping, date) + 1 > newRoom.capacity) {
        throw new UnprocessableEntityException('В новой комнате нет свободных мест.');
      }

      // даты: D ≤ сегодня (400) и D > checkInDate текущего проживания (422, R-D-55)
      if (dto.date > todayIso()) {
        throw new BadRequestException('Дата переселения не может быть в будущем.');
      }
      if (dto.date <= toIsoDate(active.checkInDate)) {
        throw new UnprocessableEntityException(
          'Дата переселения должна быть позже даты заселения.',
        );
      }

      // 4) завершение старой записи: последний день — D − 1 (R-D-55)
      const checkOutDate = new Date(addDaysIso(dto.date, -1));
      const closed = await tx.accommodation.updateMany({
        where: { id: active.id, status: 'ACTIVE' },
        data: { status: 'COMPLETED', checkOutDate },
      });
      if (closed.count === 0) {
        throw new UnprocessableEntityException('Проживание уже завершено: переселение невозможно.');
      }

      // 5) новая запись: первый день в новой комнате — D
      const created = await withDbErrors(() =>
        tx.accommodation.create({
          data: {
            studentId: dto.studentId,
            roomId: dto.newRoomId,
            checkInDate: date,
            status: 'ACTIVE',
            createdBy: actor.id,
          },
          include: ACC_INCLUDE,
        }),
      );

      // 6) аудит — одна запись с обеими записями проживания (R-D-38)
      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'ACCOMMODATION_RELOCATE',
        entityType: 'Accommodation',
        entityId: created.id,
        previousValues: {
          accommodationId: active.id,
          roomId: active.roomId,
          status: 'COMPLETED',
          checkOutDate: toIsoDate(checkOutDate),
        },
        newValues: {
          accommodationId: created.id,
          roomId: dto.newRoomId,
          status: 'ACTIVE',
          checkInDate: dto.date,
        },
        description: 'Переселение',
      });

      return { data: toAccommodationView(created) };
    });
  }

  /**
   * POST /accommodations/:id/cancel — только ADMIN (R-D-54): ACTIVE →
   * CANCELLED без заполнения checkOutDate; CANCELLED ≠ выселение — запись
   * не участвует в EXCLUDE и подсчёте вместимости.
   */
  async cancel(id: string, actor: AuthUser): Promise<{ data: AccommodationView }> {
    return withTransaction(this.prisma, async (tx) => {
      const acc = await tx.accommodation.findUnique({ where: { id }, include: ACC_INCLUDE });
      if (!acc) throw new NotFoundException('Запись о заселении не найдена.');
      if (acc.status !== 'ACTIVE') {
        throw new UnprocessableEntityException('Запись не активна: отмена невозможна.');
      }

      const result = await tx.accommodation.updateMany({
        where: { id, status: 'ACTIVE' },
        data: { status: 'CANCELLED' },
      });
      if (result.count === 0) {
        throw new UnprocessableEntityException('Запись уже не активна: отмена невозможна.');
      }

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'ACCOMMODATION_CANCEL',
        entityType: 'Accommodation',
        entityId: id,
        previousValues: { status: 'ACTIVE' },
        newValues: { status: 'CANCELLED' },
        description: 'Отмена заселения',
      });

      return { data: toAccommodationView({ ...acc, status: 'CANCELLED' }) };
    });
  }

  // ---------- вспомогательные ----------

  /**
   * Транзакция заселения/переселения: последний рубеж вместимости —
   * `trg_room_capacity` поднимает ROOM_CAPACITY_EXCEEDED на COMMIT
   * (маппинг в 422 с русским сообщением вместо 500).
   */
  private async inCapacityTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await withTransaction(this.prisma, fn);
    } catch (e) {
      if (isRoomCapacityExceeded(e)) {
        throw new UnprocessableEntityException('В комнате нет свободных мест.');
      }
      throw e;
    }
  }
}
