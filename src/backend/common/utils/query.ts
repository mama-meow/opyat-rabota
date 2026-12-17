/**
 * Общие helpers для query-параметров списков (API §12–15, этап Э5):
 * обе формы записи фильтра (`filter[x]` и `filter: { x }`) и белый список сортировки.
 */

import { BadRequestException } from '@nestjs/common';

/**
 * Значение фильтра: поддерживает плоскую (`filter[buildingId]`) и вложенную
 * (`filter: { buildingId }`) формы записи — как в GET /students.
 */
export function filterValue(query: object, key: string): string | undefined {
  const rec = query as Record<string, unknown>;
  const flat = rec[`filter[${key}]`];
  if (typeof flat === 'string') return flat;
  const nested = rec.filter;
  if (nested && typeof nested === 'object') {
    const value = (nested as Record<string, unknown>)[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export interface ParsedSort {
  field: string;
  direction: 'asc' | 'desc';
}

/**
 * Разбор `sort=field:asc|desc` с белым списком полей (API §15).
 * Некорректное значение → 400 VALIDATION_ERROR.
 */
export function parseSortParam(
  raw: string | undefined,
  allowed: ReadonlySet<string>,
): ParsedSort | undefined {
  if (!raw) return undefined;
  const [field, dirRaw] = raw.split(':');
  const dir = (dirRaw ?? 'asc').toLowerCase();
  if (!allowed.has(field) || (dir !== 'asc' && dir !== 'desc')) {
    throw new BadRequestException(
      `Некорректная сортировка. Допустимые поля: ${[...allowed].join(', ')}; направление: asc|desc.`,
    );
  }
  return { field, direction: dir };
}

/** Пустая строка → null (опциональные текстовые поля DTO). */
export function normalizeOptional<T extends object>(dto: T): T {
  const out: Record<string, unknown> = { ...(dto as Record<string, unknown>) };
  for (const [key, value] of Object.entries(out)) {
    if (value === '') out[key] = null;
  }
  return out as T;
}

/** Есть ли в DTO непредоставленные (определённые) поля для PATCH. */
export function hasProvidedFields(dto: object): boolean {
  return Object.values(dto).some((value) => value !== undefined);
}
