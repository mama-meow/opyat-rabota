import { Module } from '@nestjs/common';
import { FinanceAnalyticsController } from './finance-analytics.controller';
import { FinanceAnalyticsService } from './finance-analytics.service';

/** Модуль «Финансовая аналитика» (API §16.14, R-D-61, этап Э7). */
@Module({
  controllers: [FinanceAnalyticsController],
  providers: [FinanceAnalyticsService],
  exports: [FinanceAnalyticsService],
})
export class FinanceAnalyticsModule {}
