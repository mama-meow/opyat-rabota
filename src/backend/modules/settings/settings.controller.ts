import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { SettingsService } from './settings.service';
import { UpdateSettingDto } from './dto/update-setting.dto';

/**
 * Настройки (API §16.19): только ADMIN; whitelist-ключи и валидация
 * значений — на Backend (SettingsService). Нет удаления настроек.
 */
@Controller('settings')
export class SettingsController {
  constructor(private readonly service: SettingsService) {}

  @Get()
  @Roles(ROLE_ADMIN)
  list(): ReturnType<SettingsService['list']> {
    return this.service.list();
  }

  @Get(':key')
  @Roles(ROLE_ADMIN)
  get(@Param('key') key: string): ReturnType<SettingsService['get']> {
    return this.service.get(key);
  }

  @Patch(':key')
  @Roles(ROLE_ADMIN)
  update(
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
    @CurrentUser() user: AuthUser,
  ): ReturnType<SettingsService['update']> {
    return this.service.update(key, dto.value, user);
  }
}
