import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { FloorsController } from './floors.controller';
import { FloorsService } from './floors.service';

/** Модуль «Этажи» (API §16.6, этап Э5). */
@Module({
  imports: [AuditModule],
  controllers: [FloorsController],
  providers: [FloorsService],
})
export class FloorsModule {}
