import { Module } from '@nestjs/common';
import { SetupController } from './setup.controller';
import { SetupService } from './setup.service';

/** Первый запуск: статус и создание первого ADMIN (API §16.1). */
@Module({
  controllers: [SetupController],
  providers: [SetupService],
})
export class SetupModule {}
