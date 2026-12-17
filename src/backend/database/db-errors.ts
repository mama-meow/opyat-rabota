import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';

/**
 * Классификация ошибок PostgreSQL для маппинга в HTTP (API §18):
 *   23505 unique_violation / 23P01 exclusion_violation → 409 CONFLICT;
 *   23503 foreign_key_violation → 409 (RESTRICT: есть связанные записи);
 *   23514 check_violation → 400 BAD REQUEST;
 *   P0001 RAISE EXCEPTION из триггеров с префиксом инварианта → 409.
 * Остальные ошибки пробрасываются без изменений.
 */

const SQLSTATE_CONFLICT = new Set(['23505', '23P01', '23503']);

// Инварианты, которые поднимает БД через RAISE EXCEPTION (см. stage2_constraints)
const P0001_CONFLICT =
  /^(ROOM_CAPACITY_EXCEEDED|ALLOCATIONS_EXCEED_|ACTIVE_ALLOCATIONS_ON_REVERSED_)/;

function codeOf(e: unknown): string | undefined {
  if (typeof e === 'object' && e !== null && 'code' in e) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function messageOf(e: unknown): string {
  if (typeof e === 'object' && e !== null && 'message' in e) {
    const message = (e as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(e ?? '');
}

export function isUniqueViolation(e: unknown): boolean {
  return codeOf(e) === '23505';
}

export function isExclusionViolation(e: unknown): boolean {
  return codeOf(e) === '23P01';
}

export function isForeignKeyViolation(e: unknown): boolean {
  return codeOf(e) === '23503';
}

export function isCheckViolation(e: unknown): boolean {
  return codeOf(e) === '23514';
}

/**
 * RAISE `ROOM_CAPACITY_EXCEEDED` из отложенного `trg_room_capacity`
 * (последний рубеж вместимости, срабатывает на COMMIT) — сигнал
 * отклонить операцию как «нет свободных мест» (422), а не 500.
 */
export function isRoomCapacityExceeded(e: unknown): boolean {
  return codeOf(e) === 'P0001' && /^ROOM_CAPACITY_EXCEEDED\b/.test(messageOf(e));
}

/**
 * Преобразует ошибку БД в HTTP-исключение. Для неизвестных ошибок —
 * пробрасывает исходное исключение.
 */
export function mapDbError(e: unknown): never {
  const code = codeOf(e);
  const message = messageOf(e);

  if (code && SQLSTATE_CONFLICT.has(code)) {
    throw new ConflictException('Конфликт данных: запись нарушает ограничение целостности.');
  }
  if (code === '23514') {
    throw new BadRequestException('Нарушено ограничение CHECK: некорректные значения полей.');
  }
  if (code === 'P0001' && P0001_CONFLICT.test(message)) {
    throw new ConflictException(message.split('\n')[0]);
  }

  // Fallback для ошибок raw-запросов, где SQLSTATE приходит только в тексте
  if (/duplicate key value|unique constraint/i.test(message)) {
    throw new ConflictException('Запись с такими значениями уже существует.');
  }
  if (/exclusion constraint|conflicting key value/i.test(message)) {
    throw new ConflictException('Пересечение периодов: запись конфликтует с существующей.');
  }
  if (/violates foreign key constraint/i.test(message)) {
    throw new ConflictException('Связанные записи препятствуют операции.');
  }
  if (/violates check constraint/i.test(message)) {
    throw new BadRequestException('Нарушено ограничение CHECK: некорректные значения полей.');
  }
  if (P0001_CONFLICT.test(message)) {
    throw new ConflictException(message.split('\n')[0]);
  }

  throw e;
}

/** Обёртка: выполняет операцию и маппит ошибки БД в HTTP-исключения. */
export async function withDbErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof HttpException) throw e;
    mapDbError(e);
  }
}
