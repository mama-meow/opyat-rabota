import {
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { BackupsService } from './backups.service';

/**
 * Резервное копирование (API §16.18): только ADMIN. POST → 201 RUNNING
 * (создание в фоне, Q-BKP-03), GET — polling статуса; restore —
 * prepare → complete/abort (maintenance-режим, Э9).
 */
@Controller('backups')
export class BackupsController {
  constructor(private readonly service: BackupsService) {}

  @Get()
  @Roles(ROLE_ADMIN)
  list(): ReturnType<BackupsService['list']> {
    return this.service.list();
  }

  @Post()
  @Roles(ROLE_ADMIN)
  create(@CurrentUser() actor: AuthUser): ReturnType<BackupsService['create']> {
    return this.service.create({ type: 'MANUAL', actor });
  }

  @Get(':id')
  @Roles(ROLE_ADMIN)
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<BackupsService['get']> {
    return this.service.get(id);
  }

  @Delete(':id')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BackupsService['remove']> {
    return this.service.remove(id, actor);
  }

  /** Подготовка restore: maintenance + план для Electron (202). */
  @Post(':id/restore')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.ACCEPTED)
  prepareRestore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BackupsService['prepareRestore']> {
    return this.service.prepareRestore(id, actor);
  }

  /** Успешное восстановление: снятие maintenance (разрешено в maintenance). */
  @Post(':id/restore/complete')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  completeRestore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BackupsService['completeRestore']> {
    return this.service.completeRestore(id, actor);
  }

  /** Отмена восстановления: снятие maintenance (разрешено в maintenance). */
  @Post(':id/restore/abort')
  @Roles(ROLE_ADMIN)
  @HttpCode(HttpStatus.OK)
  abortRestore(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<BackupsService['abortRestore']> {
    return this.service.abortRestore(id, actor);
  }
}
