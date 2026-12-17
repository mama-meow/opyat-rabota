import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { AccommodationsService } from './accommodations.service';
import { CreateAccommodationDto } from './dto/create-accommodation.dto';
import { CheckOutDto } from './dto/checkout.dto';
import { RelocateDto } from './dto/relocate.dto';
import { ListAccommodationsQueryDto } from './dto/list-accommodations.query';

/**
 * Заселение/выселение/переселение (API §16.8, ТЗ §8, R-D-45/R-D-54):
 * чтение и операции — ADMIN + COMMANDANT; отмена заселения — только ADMIN.
 */
@Controller('accommodations')
export class AccommodationsController {
  constructor(private readonly service: AccommodationsService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListAccommodationsQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(id);
  }

  @Post()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  checkIn(@Body() dto: CreateAccommodationDto, @CurrentUser() user: AuthUser) {
    return this.service.checkIn(dto, user);
  }

  @Post(':id/checkout')
  @HttpCode(200)
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  checkOut(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CheckOutDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.checkOut(id, dto, user);
  }

  @Post('relocate')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  relocate(@Body() dto: RelocateDto, @CurrentUser() user: AuthUser) {
    return this.service.relocate(dto, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(ROLE_ADMIN)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.service.cancel(id, user);
  }
}
