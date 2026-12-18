import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { PaymentsService } from './payments.service';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { CancelPaymentDto } from './dto/cancel-payment.dto';
import { ListPaymentsQueryDto } from './dto/list-payments.query';

/**
 * Платежи (API §16.11, ТЗ §9.4): чтение/регистрация — A/C (R-D-59),
 * отмена — только A; идемпотентность регистрации — Idempotency-Key (§19).
 */
@Controller('payments')
export class PaymentsController {
  constructor(private readonly service: PaymentsService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListPaymentsQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Post()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  async create(
    @Body() dto: CreatePaymentDto,
    @CurrentUser() user: AuthUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.create(dto, user, idempotencyKey);
    if (result.replayed) res.status(result.status);
    return result.body;
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(ROLE_ADMIN)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelPaymentDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.cancel(id, dto, user);
  }
}
