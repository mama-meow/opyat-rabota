import { toIsoDate } from '../../common/utils/date';
import type {
  AccommodationCard,
  AccommodationView,
} from '../../../shared/types/accommodations';

/** Студент в выборке записи проживания (только ФИО). */
interface StudentRef {
  lastName: string;
  firstName: string;
  middleName: string | null;
}

/** Контекст комнаты в выборке записи проживания. */
interface RoomRef {
  number: string;
  floor: { floorNumber: number; building: { id: string; name: string } };
}

/** Строка Accommodation с ФИО студента и контекстом комнаты. */
export interface AccommodationRow {
  id: string;
  studentId: string;
  roomId: string;
  checkInDate: Date;
  checkOutDate: Date | null;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  student: StudentRef;
  room: RoomRef;
}

/** ФИО из трёх полей (пустые пропускаются). */
function fullNameOf(student: StudentRef): string {
  return [student.lastName, student.firstName, student.middleName]
    .filter(Boolean)
    .join(' ');
}

/** Запись проживания → представление API (даты YYYY-MM-DD, контекст комнаты). */
export function toAccommodationView(row: AccommodationRow): AccommodationView {
  return {
    id: row.id,
    studentId: row.studentId,
    fullName: fullNameOf(row.student),
    roomId: row.roomId,
    roomNumber: row.room.number,
    floorNumber: row.room.floor.floorNumber,
    buildingId: row.room.floor.building.id,
    buildingName: row.room.floor.building.name,
    checkInDate: toIsoDate(row.checkInDate),
    checkOutDate: row.checkOutDate ? toIsoDate(row.checkOutDate) : null,
    status: row.status,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Карточка записи (GET /accommodations/:id) — + updatedAt. */
export function toAccommodationCard(row: AccommodationRow): AccommodationCard {
  return {
    ...toAccommodationView(row),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Запись без выезда (период бессрочный — активна либо отменена). */
export interface OpenStayRow {
  checkInDate: Date;
  checkOutDate: Date | null;
}

/**
 * Максимум одновременных проживающих в периоде `[checkInDate, ∞)` среди
 * переданных записей (status <> CANCELLED) — зеркало `trg_room_capacity`:
 * точки — дата заселения и границы периодов, начинающихся позже неё.
 * Чистая функция (юнит-тест): нужное число мест = результат + 1 (новая запись).
 */
export function maxConcurrentOccupancy(
  rows: OpenStayRow[],
  checkInDate: Date,
): number {
  const from = checkInDate.getTime();
  const points = new Set<number>([from]);
  for (const row of rows) {
    const start = row.checkInDate.getTime();
    if (start > from) points.add(start);
  }

  let max = 0;
  for (const point of points) {
    let covering = 0;
    for (const row of rows) {
      const start = row.checkInDate.getTime();
      const end = row.checkOutDate ? row.checkOutDate.getTime() : Infinity;
      if (start <= point && point <= end) covering += 1;
    }
    if (covering > max) max = covering;
  }
  return max;
}
