import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AccommodationsController } from './accommodations.controller';
import { AccommodationsService } from './accommodations.service';

/** Модуль «Заселение, выселение и переселение» (этап Э6). */
@Module({
  imports: [AuditModule],
  controllers: [AccommodationsController],
  providers: [AccommodationsService],
})
export class AccommodationsModule {}
