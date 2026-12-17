/**
 * Вычисление занятости комнаты и сортировка (Э5, ТЗ §7.4):
 * занятость НЕ хранится — считается по активным Accommodation.
 */

import type { RoomOccupancyValue } from '../../../shared/types/structures';

/**
 * Занятость по количеству активных проживающих:
 * 0 → AVAILABLE; меньше вместимости → PARTIALLY_OCCUPIED; не меньше → FULL.
 * Техническое состояние (MAINTENANCE/CLOSED) хранится отдельно в `condition` (D1).
 */
export function computeRoomOccupancy(
  occupied: number,
  capacity: number,
): RoomOccupancyValue {
  if (occupied <= 0) return 'AVAILABLE';
  return occupied >= capacity ? 'FULL' : 'PARTIALLY_OCCUPIED';
}

/** Естественная сортировка номеров: «2» < «10», «101» < «102» (localeCompare numeric). */
export function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}
