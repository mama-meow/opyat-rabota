import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { StudentsController } from './students.controller';
import { StudentsService } from './students.service';
import { StudentDocumentsService } from './documents.service';

/** Модуль «Студенты» (API §16.3, этап Э4). */
@Module({
  imports: [AuditModule],
  controllers: [StudentsController],
  providers: [StudentsService, StudentDocumentsService],
})
export class StudentsModule {}
