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
import { DormitoriesService } from './dormitories.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListDormitoriesQueryDto } from './dto/list-dormitories.query';
import { CreateDormitoryDto } from './dto/create-dormitory.dto';
import { UpdateDormitoryDto } from './dto/update-dormitory.dto';

/**
 * Маршруты API §16.4 (этап Э5): чтение — A+C, мутации — только A.
 * DELETE не реализуется — CRUD без Delete (R-D-46).
 */
@Controller('dormitories')
export class DormitoriesController {
  constructor(private readonly dormitories: DormitoriesService) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(
    @Query() query: ListDormitoriesQueryDto,
  ): ReturnType<DormitoriesService['list']> {
    return this.dormitories.list(query);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  create(
    @Body() dto: CreateDormitoryDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<DormitoriesService['create']> {
    return this.dormitories.create(dto, actor);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<DormitoriesService['get']> {
    return this.dormitories.get(id);
  }

  @Patch(':id')
  @Roles(ROLE_ADMIN)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDormitoryDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<DormitoriesService['update']> {
    return this.dormitories.update(id, dto, actor);
  }
}
