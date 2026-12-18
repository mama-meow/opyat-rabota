import { Module } from '@nestjs/common';
import { FinancePeriodsController } from './finance-periods.controller';
import { FinancePeriodsService } from './finance-periods.service';

/** Модуль «Финансовые периоды» (API §16.13, этап Э7). */
@Module({
  controllers: [FinancePeriodsController],
  providers: [FinancePeriodsService],
  exports: [FinancePeriodsService],
})
export class FinancePeriodsModule {}
