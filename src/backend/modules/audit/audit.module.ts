import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';
import { AuditController } from './audit.controller';

/**
 * Журнал действий (ТЗ §12): AuditService — запись (ручная, из сервисов),
 * AuditController — GET /audit-logs (только чтение, A); deny-list секретов
 * и AuditInterceptor (страховка покрытия) — Э9.
 */
@Global()
@Module({
  controllers: [AuditController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}
