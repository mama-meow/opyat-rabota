import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { BuildingsService } from './buildings.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListBuildingsQueryDto } from './dto/list-buildings.query';
import { CreateBuildingDto } from './dto/create-building.dto';
import { UpdateBuildingDto } from './dto/update-building.dto';

/**
 * Маршруты API §16.5 (этап Э5): чтение — A+C, мутации — только A.
 * DELETE не реализуется — CRUD без Delete (R-D-46).
 */
@Controller('buildings')
export class BuildingsController {
  constructor(private readonly buildings: BuildingsService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListBuildingsQueryDto): ReturnType<BuildingsService['list']> {
    return this.buildings.list(query);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  create(
    @Body() dto: CreateBuildingDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BuildingsService['create']> {
    return this.buildings.create(dto, actor);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<BuildingsService['get']> {
    return this.buildings.get(id);
  }

  @Get(':id/occupancy')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  occupancy(
    @Param('id', ParseUUIDPipe) id: string,
  ): ReturnType<BuildingsService['occupancy']> {
    return this.buildings.occupancy(id);
  }

  @Patch(':id')
  @Roles(ROLE_ADMIN)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBuildingDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BuildingsService['update']> {
    return this.buildings.update(id, dto, actor);
  }
}
