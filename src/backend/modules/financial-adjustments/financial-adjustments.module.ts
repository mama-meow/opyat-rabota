import { Module } from '@nestjs/common';
import { FinancialAdjustmentsController } from './financial-adjustments.controller';
import { FinancialAdjustmentsService } from './financial-adjustments.service';

/** Модуль «Финансовые корректировки» (API §16.12, этап Э7). */
@Module({
  controllers: [FinancialAdjustmentsController],
  providers: [FinancialAdjustmentsService],
  exports: [FinancialAdjustmentsService],
})
export class FinancialAdjustmentsModule {}
