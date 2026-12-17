import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';
import { RoomPhotosService } from './room-photos.service';

/** Модуль «Комнаты + фотографии» (API §16.7, этап Э5). */
@Module({
  imports: [AuditModule],
  controllers: [RoomsController],
  providers: [RoomsService, RoomPhotosService],
  exports: [RoomPhotosService],
})
export class RoomsModule {}
