import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { FloorsService } from './floors.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListFloorsQueryDto } from './dto/list-floors.query';
import { CreateFloorDto } from './dto/create-floor.dto';
import { UpdateFloorDto } from './dto/update-floor.dto';

/**
 * Маршруты API §16.6 (этап Э5): чтение — A+C, мутации — только A.
 * GET /floors/:id не предусмотрен (только список с filter[buildingId]).
 * DELETE не реализуется — CRUD без Delete (R-D-46).
 */
@Controller('floors')
export class FloorsController {
  constructor(private readonly floors: FloorsService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListFloorsQueryDto): ReturnType<FloorsService['list']> {
    return this.floors.list(query);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  create(
    @Body() dto: CreateFloorDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<FloorsService['create']> {
    return this.floors.create(dto, actor);
  }

  @Patch(':id')
  @Roles(ROLE_ADMIN)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateFloorDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<FloorsService['update']> {
    return this.floors.update(id, dto, actor);
  }
}
