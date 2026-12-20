import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { Tx } from '../../database/transactions';
import type { AuditLogItem } from '../../../shared/types/audit';
import type { PageMeta } from '../../../shared/types/students';
import type { ListAuditQueryDto } from './dto/list-audit.query';
import { markAuditWritten } from './audit-context';
import { isRealDateOnly } from '../accommodations/dto/date-only';

export interface AuditEntry {
  userId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  previousValues?: Prisma.InputJsonValue;
  newValues?: Prisma.InputJsonValue;
  description?: string;
}

/**
 * ТЗ §12: «Не записывать пароли, секреты и избыточные персональные данные».
 * Deny-list ключей: значение секретного поля не попадает в журнал ни при
 * записи (защита вглубь), ни при чтении (для старых строк).
 */
const SECRET_KEY_RE =
  /password|passwd|secret|token|authorization|jwt|cookie|credential|api[-_]?key|private[-_]?key/i;

/** Ограничение глубины обхода снимков. */
const MAX_DEPTH = 6;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Рекурсивная чистка JSON-снимка: удаляет поля с секретами, приводит Date
 * к ISO-строке; не-JSON значения отбрасываются. Возвращает plain-JSON
 * (на границе с Prisma приводится к `InputJsonValue`).
 */
export function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (value === null) return null;
  if (depth > MAX_DEPTH) return undefined;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const sanitized = sanitizeAuditValue(item, depth + 1);
      if (sanitized !== undefined) out.push(sanitized);
    }
    return out;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) continue;
      const sanitized = sanitizeAuditValue(item, depth + 1);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    return out;
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return undefined;
}

/** plain-JSON-объект или null (для представления строк журнала). */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function toData(entry: AuditEntry) {
  return {
    userId: entry.userId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    previousValues:
      entry.previousValues === undefined
        ? undefined
        : (sanitizeAuditValue(entry.previousValues) as Prisma.InputJsonValue | undefined),
    newValues:
      entry.newValues === undefined
        ? undefined
        : (sanitizeAuditValue(entry.newValues) as Prisma.InputJsonValue | undefined),
    description: entry.description,
  };
}

function filterValue(
  query: ListAuditQueryDto,
  key: 'action' | 'entityType' | 'entityId' | 'userId',
): string | undefined {
  const flat = query[`filter[${key}]`];
  if (flat !== undefined && flat !== '') return flat;
  const nested = query.filter?.[key];
  if (nested !== undefined && nested !== '') return nested;
  return undefined;
}

function validDate(value: string | undefined, field: string): string | null {
  if (value === undefined || value === '') return null;
  if (!isRealDateOnly(value)) {
    throw new BadRequestException(`${field} должна быть в формате YYYY-MM-DD.`);
  }
  return value;
}

/**
 * Запись в AuditLog (DATABASE_DESIGN §8.x, ТЗ §12). Для событий вне
 * транзакции — best-effort (сбой аудита не должен ронять операцию); для
 * мутаций пользователей — logInTx, запись атомарна с изменением (R-D-38).
 * Каждый вызов помечает запрос как «аудировано» (AuditInterceptor, Э9).
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry): Promise<void> {
    markAuditWritten();
    try {
      await this.prisma.auditLog.create({ data: toData(entry) });
    } catch (e) {
      this.logger.error(`Не удалось записать AuditLog (${entry.action}): ${(e as Error).message}`);
    }
  }

  /** Запись внутри существующей транзакции — откатывается вместе с ней. */
  async logInTx(tx: Tx, entry: AuditEntry): Promise<void> {
    markAuditWritten();
    await tx.auditLog.create({ data: toData(entry) });
  }

  /**
   * GET /audit-logs (API §16.17): только чтение, ADMIN; фильтры в обеих
   * формах (`filter[action]` и `filter.action`), диапазон дат, пагинация.
   */
  async list(query: ListAuditQueryDto): Promise<{ data: AuditLogItem[]; meta: PageMeta }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.AuditLogWhereInput = {};

    const action = filterValue(query, 'action');
    if (action !== undefined) where.action = action;

    const entityType = filterValue(query, 'entityType');
    if (entityType !== undefined) where.entityType = entityType;

    const entityId = filterValue(query, 'entityId');
    if (entityId !== undefined) {
      if (!UUID_RE.test(entityId)) {
        throw new BadRequestException('Некорректный идентификатор сущности (entityId).');
      }
      where.entityId = entityId;
    }

    const userId = filterValue(query, 'userId');
    if (userId !== undefined) {
      if (!UUID_RE.test(userId)) {
        throw new BadRequestException('Некорректный идентификатор пользователя (userId).');
      }
      where.userId = userId;
    }

    const dateFrom = validDate(query.dateFrom, 'dateFrom');
    const dateTo = validDate(query.dateTo, 'dateTo');
    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw new BadRequestException('dateFrom не может быть позже dateTo.');
    }
    if (dateFrom || dateTo) {
      where.timestamp = {
        ...(dateFrom ? { gte: new Date(`${dateFrom}T00:00:00.000Z`) } : {}),
        ...(dateTo ? { lte: new Date(`${dateTo}T23:59:59.999Z`) } : {}),
      };
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { id: true, username: true } } },
      }),
    ]);

    return {
      data: rows.map((row) => toItem(row)),
      meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }
}

type AuditRow = Prisma.AuditLogGetPayload<{ include: { user: { select: { id: true; username: true } } } }>;

/** Строка журнала → представление; секреты вычищаются и при чтении (ТЗ §12). */
function toItem(row: AuditRow): AuditLogItem {
  return {
    id: row.id,
    user: row.user ? { id: row.user.id, username: row.user.username } : null,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    timestamp: row.timestamp.toISOString(),
    previousValues: asRecord(sanitizeAuditValue(row.previousValues)),
    newValues: asRecord(sanitizeAuditValue(row.newValues)),
    description: row.description,
  };
}
