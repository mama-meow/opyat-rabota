import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { DormitoriesController } from './dormitories.controller';
import { DormitoriesService } from './dormitories.service';

/** Модуль «Общежития» (API §16.4, этап Э5). */
@Module({
  imports: [AuditModule],
  controllers: [DormitoriesController],
  providers: [DormitoriesService],
})
export class DormitoriesModule {}
