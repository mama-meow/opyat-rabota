/** Типы модуля «Заселение, выселение и переселение» (API §16.8, этап Э6). */

import type { PageMeta } from './students';

export type { PageMeta };

export type AccommodationStatusValue = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';

/**
 * Строка списка/карточки проживания (API §16.8): контекст комнаты
 * (корпус/этаж/номер) и ФИО студента — без служебных полей Student/Room.
 */
export interface AccommodationView {
  id: string;
  studentId: string;
  fullName: string;
  roomId: string;
  roomNumber: string;
  floorNumber: number;
  buildingId: string;
  buildingName: string;
  checkInDate: string;
  checkOutDate: string | null;
  status: AccommodationStatusValue;
  createdBy: string;
  createdAt: string;
}

/** Карточка записи (GET /accommodations/:id) — + время изменения. */
export interface AccommodationCard extends AccommodationView {
  updatedAt: string;
}

/** POST /accommodations — заселение (ТЗ §8.1). */
export interface CheckInPayload {
  studentId: string;
  roomId: string;
  checkInDate: string;
}

/** POST /accommodations/:id/checkout — только дата, без причины (R-D-53). */
export interface CheckOutPayload {
  checkOutDate: string;
}

/**
 * POST /accommodations/relocate — переселение; `date` — первый день
 * в новой комнате (R-D-55).
 */
export interface RelocatePayload {
  studentId: string;
  newRoomId: string;
  date: string;
}

/** Параметры списка GET /accommodations (API §16.8). */
export interface AccommodationListParams {
  page?: number;
  limit?: number;
  status?: string;
  studentId?: string;
  roomId?: string;
  buildingId?: string;
  /** Диапазон по дате заселения (checkInDate). */
  dateFrom?: string;
  dateTo?: string;
  sort?: string;
}
