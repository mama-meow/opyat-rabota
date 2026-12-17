import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { RoomsService } from './rooms.service';
import { RoomPhotosService } from './room-photos.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { ListRoomsQueryDto } from './dto/list-rooms.query';
import { CreateRoomDto } from './dto/create-room.dto';
import { UpdateRoomDto } from './dto/update-room.dto';
import { UploadRoomPhotoDto } from './dto/upload-room-photo.dto';
import { SetRoomPhotoMainDto } from './dto/set-room-photo-main.dto';

/**
 * Маршруты API §16.7 (этап Э5): чтение — A+C, мутации (комнаты и фото) —
 * только A. DELETE комнаты/этажа/корпуса/общежития не предусмотрены
 * (R-D-46), удаление фотографии — разрешено (не относится к структурам).
 * `occupancy` в DTO не принимается → 422 (защита §7.4 ТЗ).
 */
@Controller('rooms')
export class RoomsController {
  constructor(
    private readonly rooms: RoomsService,
    private readonly photos: RoomPhotosService,
  ) {}

  @Get()
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  list(@Query() query: ListRoomsQueryDto): ReturnType<RoomsService['list']> {
    return this.rooms.list(query);
  }

  @Post()
  @Roles(ROLE_ADMIN)
  create(
    @Body() dto: CreateRoomDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<RoomsService['create']> {
    return this.rooms.create(dto, actor);
  }

  @Get(':id')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  get(@Param('id', ParseUUIDPipe) id: string): ReturnType<RoomsService['get']> {
    return this.rooms.get(id);
  }

  @Patch(':id')
  @Roles(ROLE_ADMIN)
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRoomDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<RoomsService['update']> {
    return this.rooms.update(id, dto, actor);
  }

  @Post(':id/photos')
  @Roles(ROLE_ADMIN)
  uploadPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UploadRoomPhotoDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<RoomPhotosService['upload']> {
    return this.photos.upload(id, dto, actor);
  }

  @Patch(':id/photos/:photoId')
  @Roles(ROLE_ADMIN)
  setMainPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
    @Body() dto: SetRoomPhotoMainDto,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<RoomPhotosService['setMain']> {
    return this.photos.setMain(id, photoId, dto, actor);
  }

  @Delete(':id/photos/:photoId')
  @Roles(ROLE_ADMIN)
  removePhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('photoId', ParseUUIDPipe) photoId: string,
    @CurrentUser() actor: AuthUser,
  ): ReturnType<RoomPhotosService['remove']> {
    return this.photos.remove(id, photoId, actor);
  }
}
