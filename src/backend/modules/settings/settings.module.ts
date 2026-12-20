import { Module } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { SettingsController } from './settings.controller';

/**
 * Настройки (API §16.19, ТЗ §14): whitelist-ключи, валидация на Backend,
 * только ADMIN. `system.maintenance` — readonly-флаг для restore (Э9).
 */
@Module({
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
