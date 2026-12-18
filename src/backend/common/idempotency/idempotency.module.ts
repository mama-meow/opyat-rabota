import { Global, Module } from '@nestjs/common';
import { IdempotencyService } from './idempotency.service';

/** Глобальный модуль идемпотентности финансовых операций (R-D-56). */
@Global()
@Module({
  providers: [IdempotencyService],
  exports: [IdempotencyService],
})
export class IdempotencyModule {}
