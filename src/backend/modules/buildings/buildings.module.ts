import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BuildingsController } from './buildings.controller';
import { BuildingsService } from './buildings.service';

/** Модуль «Корпуса» (API §16.5, этап Э5). */
@Module({
  imports: [AuditModule],
  controllers: [BuildingsController],
  providers: [BuildingsService],
})
export class BuildingsModule {}
