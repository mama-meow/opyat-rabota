import { Controller, Get, Query } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { AuditService } from './audit.service';
import { ListAuditQueryDto } from './dto/list-audit.query';

/**
 * Журнал действий (API §16.17, ТЗ §12): только чтение, только ADMIN.
 * Маршруты изменения/удаления отсутствуют намеренно — записи журнала
 * неизменяемы через API.
 */
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly service: AuditService) {}

  @Get()
  @Roles(ROLE_ADMIN)
  list(
    @Query() query: ListAuditQueryDto,
    @CurrentUser() _user: AuthUser,
  ): ReturnType<AuditService['list']> {
    return this.service.list(query);
  }
}
