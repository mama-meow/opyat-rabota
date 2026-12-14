import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma.service';

/**
 * Транзакционные хелперы Этапа 2 (DATABASE_DESIGN §16):
 * - фиксированный порядок блокировок Payment → Charge (анти-deadlock);
 * - блокировка строки Room перед проверкой вместимости;
 * - get-or-create OPEN-периода финансовой операции (Q-FIN-13).
 */
export type Tx = Prisma.TransactionClient;

/** Выполняет callback в одной транзакции Prisma. */
export async function withTransaction<T>(
  prisma: PrismaService,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

/** Блокирует строку платежа (порядок: сначала Payment, затем Charge). */
export async function lockPayment(tx: Tx, paymentId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "finance"."Payment" WHERE id = ${paymentId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new ConflictException('Платёж не найден.');
}

/** Блокирует строку начисления (второй шаг порядка Payment → Charge). */
export async function lockCharge(tx: Tx, chargeId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "finance"."Charge" WHERE id = ${chargeId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new ConflictException('Начисление не найдено.');
}

/** Блокирует строку комнаты перед проверкой/изменением занятости. */
export async function lockRoom(tx: Tx, roomId: string): Promise<void> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM "Room" WHERE id = ${roomId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new ConflictException('Комната не найдена.');
}

interface PeriodRow {
  id: string;
  year: number;
  month: number;
  status: 'OPEN' | 'CLOSED';
  closedBy: string | null;
  closedAt: Date | null;
  createdAt: Date;
}

/**
 * Возвращает OPEN-финансовый период (year, month), создавая его при
 * отсутствии. Вызывается внутри транзакции финансовой операции.
 * Гонка на создание закрывается INSERT … ON CONFLICT DO NOTHING
 * (без отката транзакции) + повторным чтением.
 */
export async function getOrCreateOpenPeriod(
  tx: Tx,
  year: number,
  month: number,
): Promise<PeriodRow> {
  const inserted = await tx.$queryRaw<PeriodRow[]>`
    INSERT INTO "finance"."FinancePeriod" ("year", "month", "status")
    VALUES (${year}, ${month}, 'OPEN')
    ON CONFLICT ("year", "month") DO NOTHING
    RETURNING id, year, month, status, "closedBy", "closedAt", "createdAt"`;

  if (inserted.length > 0) return inserted[0];

  const existing = await tx.$queryRaw<PeriodRow[]>`
    SELECT id, year, month, status, "closedBy", "closedAt", "createdAt"
      FROM "finance"."FinancePeriod"
     WHERE year = ${year} AND month = ${month}`;
  if (existing.length === 0) {
    throw new ConflictException('Финансовый период не удалось получить.');
  }
  if (existing[0].status !== 'OPEN') {
    throw new ConflictException(
      `Финансовый период ${year}-${String(month).padStart(2, '0')} закрыт.`,
    );
  }
  return existing[0];
}
