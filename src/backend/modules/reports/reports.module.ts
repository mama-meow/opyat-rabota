import { Module } from '@nestjs/common';
import { FinanceAnalyticsModule } from '../finance/finance-analytics.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/** Модуль отчётов (API §16.16, ТЗ §10, этап Э8). */
@Module({
  imports: [FinanceAnalyticsModule],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
