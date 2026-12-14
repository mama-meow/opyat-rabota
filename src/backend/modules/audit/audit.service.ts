import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { Tx } from '../../database/transactions';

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
 * Запись в AuditLog (DATABASE_DESIGN §8.x). Для событий вне транзакции —
 * best-effort (сбой аудита не должен ронять операцию); для мутаций
 * пользователей — logInTx, запись атомарна с изменением (R-D-38).
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry): Promise<void> {
    try {
      await this.prisma.auditLog.create({ data: toData(entry) });
    } catch (e) {
      this.logger.error(`Не удалось записать AuditLog (${entry.action}): ${(e as Error).message}`);
    }
  }

  /** Запись внутри существующей транзакции — откатывается вместе с ней. */
  async logInTx(tx: Tx, entry: AuditEntry): Promise<void> {
    await tx.auditLog.create({ data: toData(entry) });
  }
}

function toData(entry: AuditEntry) {
  return {
    userId: entry.userId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    previousValues: entry.previousValues,
    newValues: entry.newValues,
    description: entry.description,
  };
}
