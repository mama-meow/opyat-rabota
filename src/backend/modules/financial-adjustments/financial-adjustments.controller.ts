import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { FinancialAdjustmentsService } from './financial-adjustments.service';
import { CreateAdjustmentDto } from './dto/create-adjustment.dto';
import { ListAdjustmentsQueryDto } from './dto/list-adjustments.query';

/**
 * Финансовые корректировки (API §16.12, ТЗ §9.5): только A (R-D-59);
 * операции неизменяемы (PATCH/DELETE нет); идемпотентность — Idempotency-Key.
 */
@Controller('financial-adjustments')
export class FinancialAdjustmentsController {
  constructor(private readonly service: FinancialAdjustmentsService) {}

  @Get()
  @Roles(ROLE_ADMIN)
  list(@Query() query: ListAdjustmentsQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  async create(
    @Body() dto: CreateAdjustmentDto,
    @CurrentUser() user: AuthUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.create(dto, user, idempotencyKey);
    if (result.replayed) res.status(result.status);
    return result.body;
  }
}
