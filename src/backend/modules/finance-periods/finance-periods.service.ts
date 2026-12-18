import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction, type Tx } from '../../database/transactions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { FinancePeriodView } from '../../../shared/types/finance';
import { withFinanceErrors } from '../finance/finance-common';
import { toPeriodView } from '../finance/finance-view';

/**
 * Модуль «Финансовые периоды» (API §16.13, R-D-18, этап Э7):
 * close — get-or-create и закрытие (уже закрыт → 422), reopen — только
 * повторное открытие (уже открыт → 422); закрытый период блокирует
 * начисления/платежи/корректировки (проверка в соответствующих сервисах,
 * КП-5); аудит FINANCE_PERIOD_CLOSE / FINANCE_PERIOD_REOPEN.
 */
@Injectable()
export class FinancePeriodsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /finance-periods — список (A, C), по убыванию года/месяца. */
  async list(): Promise<{ data: FinancePeriodView[] }> {
    const rows = await this.prisma.financePeriod.findMany({
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });
    return { data: rows.map(toPeriodView) };
  }

  /** POST /finance-periods/:year/:month/close (только A). */
  async close(year: number, month: number, actor: AuthUser): Promise<{
    data: FinancePeriodView;
  }> {
    const label = `${year}-${String(month).padStart(2, '0')}`;
    return withFinanceErrors(() =>
      withTransaction(this.prisma, async (tx) => {
        const period = await this.getOrCreate(tx, year, month);
        if (period.status === 'CLOSED') {
          throw new UnprocessableEntityException(
            `Финансовый период ${label} уже закрыт.`,
          );
        }
        const updated = await tx.financePeriod.update({
          where: { id: period.id },
          data: { status: 'CLOSED', closedAt: new Date() },
        });
        await this.audit.logInTx(tx, {
          userId: actor.id,
          action: 'FINANCE_PERIOD_CLOSE',
          entityType: 'FinancePeriod',
          entityId: period.id,
          previousValues: { status: 'OPEN' },
          newValues: { status: 'CLOSED', period: label },
          description: `Закрытие финансового периода ${label}`,
        });
        return { data: toPeriodView(updated) };
      }),
    );
  }

  /** POST /finance-periods/:year/:month/reopen (только A, R-D-18). */
  async reopen(year: number, month: number, actor: AuthUser): Promise<{
    data: FinancePeriodView;
  }> {
    const label = `${year}-${String(month).padStart(2, '0')}`;
    return withFinanceErrors(() =>
      withTransaction(this.prisma, async (tx) => {
        const period = await tx.financePeriod.findUnique({
          where: { year_month: { year, month } },
        });
        if (!period) {
          throw new NotFoundException(
            `Финансовый период ${label} не найден: открывать нечего.`,
          );
        }
        if (period.status === 'OPEN') {
          throw new UnprocessableEntityException(
            `Финансовый период ${label} уже открыт.`,
          );
        }
        const updated = await tx.financePeriod.update({
          where: { id: period.id },
          data: { status: 'OPEN', closedAt: null },
        });
        await this.audit.logInTx(tx, {
          userId: actor.id,
          action: 'FINANCE_PERIOD_REOPEN',
          entityType: 'FinancePeriod',
          entityId: period.id,
          previousValues: { status: 'CLOSED' },
          newValues: { status: 'OPEN', period: label },
          description: `Повторное открытие финансового периода ${label}`,
        });
        return { data: toPeriodView(updated) };
      }),
    );
  }

  /** Get-or-create OPEN периода (R-D-18; закрытого создать нельзя — 422). */
  private async getOrCreate(tx: Tx, year: number, month: number) {
    const existing = await tx.financePeriod.findUnique({
      where: { year_month: { year, month } },
    });
    if (existing) return existing;
    return tx.financePeriod.create({ data: { year, month, status: 'OPEN' } });
  }
}
