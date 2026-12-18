import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import { DashboardService } from './dashboard.service';
import { ChartsQueryDto, RecentQueryDto } from './dto/dashboard.query';

/**
 * Dashboard (API §16.15, ТЗ §11, этап Э8): summary/charts/recent —
 * роли A и C (R-D-59: C видит начисления/платежи/задолженность).
 */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get('summary')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  summary() {
    return this.service.summary();
  }

  @Get('charts')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  charts(@Query() query: ChartsQueryDto) {
    return this.service.charts(query.chart, query.dateFrom, query.dateTo);
  }

  @Get('recent')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  recent(@Query() query: RecentQueryDto) {
    return this.service.recent(query.limit);
  }
}
