import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import { FinanceAnalyticsService } from './finance-analytics.service';

/** Query GET /finance/analytics (API §16.14): dateFrom?/dateTo? — YYYY-MM-DD. */
interface AnalyticsQuery {
  dateFrom?: string;
  dateTo?: string;
}

/**
 * Финансовая аналитика (API §16.14, R-D-61): только ADMIN (R-D-59);
 * полная аналитика Dashboard — Этап 8.
 */
@Controller('finance')
export class FinanceAnalyticsController {
  constructor(private readonly service: FinanceAnalyticsService) {}

  @Get('analytics')
  @Roles(ROLE_ADMIN)
  get(@Query() query: AnalyticsQuery) {
    return this.service.get(query.dateFrom, query.dateTo);
  }
}
