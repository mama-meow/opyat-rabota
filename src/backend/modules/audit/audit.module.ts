import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';

/**
 * Заготовка аудита (Э3): запись событий auth/users в AuditLog.
 * Полноценный AuditInterceptor и модуль отчётов — Э9 (DEVELOPMENT_PLAN).
 */
@Global()
@Module({
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
