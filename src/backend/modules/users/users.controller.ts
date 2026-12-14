import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { UsersService } from './users.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListUsersQueryDto } from './dto/list-users.query';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';

/** Маршруты API §16.2 — только ADMIN. */
@Controller('users')
@Roles(ROLE_ADMIN)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  list(@Query() query: ListUsersQueryDto): ReturnType<UsersService['list']> {
    return this.users.list(query);
  }

  @Post()
  create(
    @Body() dto: CreateUserDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<UsersService['create']> {
    return this.users.create(dto, actor.id);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<UsersService['get']> {
    return this.users.get(id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateUserDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<UsersService['update']> {
    return this.users.update(id, dto, actor.id);
  }

  @Post(':id/reset-password')
  @HttpCode(HttpStatus.OK)
  resetPassword(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResetPasswordDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<UsersService['resetPassword']> {
    return this.users.resetPassword(id, dto, actor.id);
  }
}
