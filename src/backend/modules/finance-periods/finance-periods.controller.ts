import { Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { FinancePeriodsService } from './finance-periods.service';
import { PeriodParamsDto } from './dto/period-params.dto';

/**
 * Финансовые периоды (API §16.13, R-D-18): чтение — A/C, close/reopen —
 * только A; закрытый период блокирует финансовые операции (КП-5).
 */
@Controller('finance-periods')
export class FinancePeriodsController {
  constructor(private readonly service: FinancePeriodsService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list() {
    return this.service.list();
  }

  @Post(':year/:month/close')
  @HttpCode(200)
  @Roles(ROLE_ADMIN)
  close(@Param() params: PeriodParamsDto, @CurrentUser() user: AuthUser) {
    return this.service.close(params.year, params.month, user);
  }

  @Post(':year/:month/reopen')
  @HttpCode(200)
  @Roles(ROLE_ADMIN)
  reopen(@Param() params: PeriodParamsDto, @CurrentUser() user: AuthUser) {
    return this.service.reopen(params.year, params.month, user);
  }
}
