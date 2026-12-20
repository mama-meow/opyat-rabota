import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { IdempotencyKey } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction, type Tx } from '../../database/transactions';
import { markAuditWritten } from '../../modules/audit/audit-context';

/** Срок жизни ключа — 24 ч (R-D-56, API §19). */
const TTL_MS = 24 * 60 * 60 * 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Нормализованное представление тела запроса: рекурсивная сортировка ключей,
 * чтобы порядок полей в JSON не менял хеш (R-D-56).
 */
export function normalizeBody(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(src).sort()) {
      if (src[key] !== undefined) out[key] = sortValue(src[key]);
    }
    return out;
  }
  return value;
}

/** SHA-256 нормализованного тела (R-D-56). */
export function hashBody(value: unknown): string {
  return createHash('sha256').update(normalizeBody(value)).digest('hex');
}

function isUniqueViolation(e: unknown): boolean {
  return (
    typeof e === 'object' &&
    e !== null &&
    'code' in e &&
    (e as { code?: unknown }).code === 'P2002'
  );
}

export interface IdempotentResult<T> {
  /** true — повтор: возвращён сохранённый ответ, операция не выполнялась. */
  replayed: boolean;
  status: number;
  body: T;
}

/**
 * Идемпотентность финансовых операций (R-D-56, API §19):
 * - таблица `IdempotencyKey` в PostgreSQL, уникальность (userId, scope, key);
 * - запись ключа и самой операции — одной транзакцией (сбой откатывает оба);
 * - повтор идентичного тела → сохранённый статус/ответ без повторного
 *   выполнения; другое тело → 409 IDEMPOTENCY_CONFLICT;
 * - конкурентные повторы упираются в unique-индекс и уходят в ветку повтора;
 * - TTL 24 ч, истёкшие записи очищаются, до истечения ключ неповторяем.
 */
@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  async execute<T>(params: {
    userId: string;
    /** Endpoint операции, например `POST /payments`. */
    scope: string;
    key: string | undefined | null;
    body: unknown;
    run: (tx: Tx) => Promise<{ status: number; body: T }>;
    /** Защита от бесконечного повтора при гонке очистки (внутренний счётчик). */
    attempt?: number;
  }): Promise<IdempotentResult<T>> {
    const key = params.key?.trim() ?? '';
    if (!UUID_RE.test(key)) {
      throw new BadRequestException(
        'Заголовок Idempotency-Key обязателен и должен быть UUID.',
      );
    }

    const requestHash = hashBody(params.body);
    const now = new Date();

    // Очистка истёкших ключей (best-effort, не должна ронять операцию)
    try {
      await this.prisma.idempotencyKey.deleteMany({
        where: { expiresAt: { lt: now } },
      });
    } catch {
      /* ignore */
    }

    const existing = await this.findKey(params.userId, params.scope, key);
    if (existing) return this.replay(existing, requestHash);

    try {
      return await withTransaction(this.prisma, async (tx) => {
        await tx.idempotencyKey.create({
          data: {
            key,
            userId: params.userId,
            scope: params.scope,
            requestHash,
            httpStatus: 0,
            responseBody: {},
            expiresAt: new Date(Date.now() + TTL_MS),
          },
        });
        const result = await params.run(tx);
        await tx.idempotencyKey.updateMany({
          where: { userId: params.userId, scope: params.scope, key },
          data: { httpStatus: result.status, responseBody: result.body as Prisma.InputJsonValue },
        });
        return { replayed: false, ...result };
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // Конкурентный повтор: строка уже закоммичена другим запросом
      const row = await this.findKey(params.userId, params.scope, key);
      if (row) return this.replay(row, requestHash);
      // Ключ истёк между чтениями — освобождаем и повторяем один раз
      const attempt = params.attempt ?? 0;
      if (attempt < 1) {
        await this.prisma.idempotencyKey.deleteMany({
          where: { userId: params.userId, scope: params.scope, key, expiresAt: { lt: new Date() } },
        });
        return this.execute({ ...params, attempt: attempt + 1 });
      }
      throw e;
    }
  }

  private async findKey(
    userId: string,
    scope: string,
    key: string,
  ): Promise<IdempotencyKey | null> {
    const row = await this.prisma.idempotencyKey.findUnique({
      where: { userId_scope_key: { userId, scope, key } },
    });
    if (!row) return null;
    if (row.expiresAt.getTime() <= Date.now()) return null; // до истечения — живой ключ
    return row;
  }

  private replay<T>(row: IdempotencyKey, requestHash: string): IdempotentResult<T> {
    if (row.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency-Key уже использован с другим телом запроса.',
      });
    }
    // Повтор уже отражён в журнале событием исходной операции (Э9):
    // резервное API_MUTATION для него не требуется.
    markAuditWritten();
    return {
      replayed: true,
      status: row.httpStatus,
      body: row.responseBody as T,
    };
  }
}
