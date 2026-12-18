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
import { ChargesService } from './charges.service';
import { CreateChargeDto } from './dto/create-charge.dto';
import { GenerateChargesDto } from './dto/generate-charges.dto';
import { ListChargesQueryDto } from './dto/list-charges.query';

/**
 * Начисления (API §16.10, ТЗ §9.2–9.3): чтение — A/C, ручное начисление
 * и генерация — только A (R-D-59); идемпотентность ручного — Idempotency-Key.
 */
@Controller('charges')
export class ChargesController {
  constructor(private readonly service: ChargesService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListChargesQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  async create(
    @Body() dto: CreateChargeDto,
    @CurrentUser() user: AuthUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.create(dto, user, idempotencyKey);
    if (result.replayed) res.status(result.status);
    return result.body;
  }

  @Post('generate')
  @HttpCode(200)
  @Roles(ROLE_ADMIN)
  generate(@Body() dto: GenerateChargesDto, @CurrentUser() user: AuthUser) {
    return this.service.generate(dto, user);
  }
}
