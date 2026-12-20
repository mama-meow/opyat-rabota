import { Module } from '@nestjs/common';
import { BackupsService } from './backups.service';
import { BackupsController } from './backups.controller';
import { BackupSchedulerService } from './backup-scheduler.service';
import { PgTools } from './pg-tools';

/**
 * Резервное копирование (ТЗ §14, API §16.18): создание (pg_dump + storage +
 * manifest + проверка), список/статус/удаление, планировщик R-D-69.
 * Restore (maintenance + Electron IPC) — шаг 6 Э9.
 */
@Module({
  controllers: [BackupsController],
  providers: [BackupsService, BackupSchedulerService, PgTools],
  exports: [BackupsService],
})
export class BackupsModule {}
