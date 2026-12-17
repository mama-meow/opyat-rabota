import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction } from '../../database/transactions';
import { getDataDir } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import { isSafeOriginalFileName, matchesMagicBytes } from '../../common/utils/file-validation';
import type { AuthUser } from '../../../shared/types/auth';
import type { RoomPhotoView } from '../../../shared/types/structures';
import {
  MAX_ROOM_PHOTO_BYTES,
  type UploadRoomPhotoDto,
} from './dto/upload-room-photo.dto';
import type { SetRoomPhotoMainDto } from './dto/set-room-photo-main.dto';

/** Подкаталог хранения относительно `<dataDir>/storage/` (DATABASE_DESIGN §8.5). */
export const ROOM_PHOTOS_SUBDIR = 'room-photos';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

/** Абсолютный путь фото по относительному пути из БД (белый список сегментов). */
export function resolveRoomPhotoPath(relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  if (parts.length !== 3 || parts.some((p) => p === '.' || p === '..') || parts[0] !== ROOM_PHOTOS_SUBDIR) {
    throw new BadRequestException('Некорректный путь фотографии.');
  }
  return join(getDataDir(), 'storage', ...parts);
}

function toView(row: {
  id: string;
  roomId: string;
  filePath: string;
  originalFileName: string | null;
  mimeType: string;
  sizeBytes: bigint;
  isMain: boolean;
  createdAt: Date;
}): RoomPhotoView {
  return {
    id: row.id,
    roomId: row.roomId,
    filePath: row.filePath,
    originalFileName: row.originalFileName ?? null,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes.toString(),
    isMain: row.isMain,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Фотографии комнат (API §16.7, R-D-36/47/50): единый механизм JSON+base64
 * (не multipart); лимит 10 МБ, png/jpeg/webp, проверка сигнатуры;
 * хранение — `<dataDir>/storage/room-photos/<roomId>/<uuid>.<ext>`;
 * main-фото — частичный UNIQUE (один на комнату).
 * Лимита количества фото нет (R-D-50).
 */
@Injectable()
export class RoomPhotosService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async upload(
    roomId: string,
    dto: UploadRoomPhotoDto,
    actor: AuthUser,
  ): Promise<{ data: RoomPhotoView }> {
    await this.mustRoomExist(roomId);

    if (!isSafeOriginalFileName(dto.originalFileName)) {
      throw new BadRequestException('Недопустимое имя файла.');
    }

    const bytes = Buffer.from(dto.data, 'base64');
    if (bytes.length === 0) {
      throw new BadRequestException('Пустой файл.');
    }
    if (bytes.length > MAX_ROOM_PHOTO_BYTES) {
      throw new PayloadTooLargeException('Файл превышает лимит 10 МБ.');
    }
    if (!matchesMagicBytes(dto.mimeType, bytes)) {
      throw new BadRequestException('Содержимое файла не соответствует заявленному типу.');
    }

    const ext = EXTENSION_BY_MIME[dto.mimeType];
    const fileName = `${randomUUID()}${ext}`;
    const relativePath = `${ROOM_PHOTOS_SUBDIR}/${roomId}/${fileName}`;
    const absolutePath = resolveRoomPhotoPath(relativePath);

    await mkdir(join(getDataDir(), 'storage', ROOM_PHOTOS_SUBDIR, roomId), { recursive: true });
    await writeFile(absolutePath, bytes);

    const isMain = dto.isMain === true;
    let row;
    try {
      row = await withTransaction(this.prisma, async (tx) => {
        if (isMain) {
          // Один main на комнату (частичный UNIQUE): снимаем предыдущий.
          await tx.roomPhoto.updateMany({
            where: { roomId, isMain: true },
            data: { isMain: false },
          });
        }
        return tx.roomPhoto.create({
          data: {
            roomId,
            filePath: relativePath,
            originalFileName: dto.originalFileName,
            mimeType: dto.mimeType,
            sizeBytes: BigInt(bytes.length),
            isMain,
          },
        });
      });
    } catch (e) {
      // Сбой записи в БД не должен оставлять файл-сироту.
      await unlink(absolutePath).catch(() => undefined);
      throw e;
    }

    await this.audit.log({
      userId: actor.id,
      action: 'ROOM_PHOTO_UPLOAD',
      entityType: 'RoomPhoto',
      entityId: row.id,
      newValues: {
        roomId,
        originalFileName: row.originalFileName ?? null,
        mimeType: row.mimeType,
        sizeBytes: bytes.length,
        isMain: row.isMain,
      },
      description: 'Загрузка фотографии комнаты',
    });

    return { data: toView(row) };
  }

  /** Назначить фото главным (PATCH /rooms/:id/photos/:photoId, `{ isMain: true }`). */
  async setMain(
    roomId: string,
    photoId: string,
    dto: SetRoomPhotoMainDto,
    actor: AuthUser,
  ): Promise<{ data: RoomPhotoView }> {
    if (dto.isMain !== true) {
      throw new BadRequestException(
        'Поддерживается только назначение главного фото: { "isMain": true }.',
      );
    }
    const row = await this.prisma.roomPhoto.findFirst({
      where: { id: photoId, roomId },
    });
    if (!row) throw new NotFoundException('Фотография не найдена.');

    const updated = await withTransaction(this.prisma, async (tx) => {
      await tx.roomPhoto.updateMany({
        where: { roomId, isMain: true, NOT: { id: photoId } },
        data: { isMain: false },
      });
      return tx.roomPhoto.update({ where: { id: photoId }, data: { isMain: true } });
    });

    await this.audit.log({
      userId: actor.id,
      action: 'ROOM_PHOTO_SET_MAIN',
      entityType: 'RoomPhoto',
      entityId: photoId,
      newValues: { roomId, isMain: true },
      description: 'Назначение главной фотографии комнаты',
    });

    return { data: toView(updated) };
  }

  /** Удаление фото (не относится к удалению структур — R-D-46): запись + файл. */
  async remove(
    roomId: string,
    photoId: string,
    actor: AuthUser,
  ): Promise<{ data: { id: string } }> {
    const row = await this.prisma.roomPhoto.findFirst({
      where: { id: photoId, roomId },
    });
    if (!row) throw new NotFoundException('Фотография не найдена.');

    await withTransaction(this.prisma, async (tx) => {
      await tx.roomPhoto.delete({ where: { id: photoId } });
      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'ROOM_PHOTO_DELETE',
        entityType: 'RoomPhoto',
        entityId: photoId,
        previousValues: {
          roomId,
          originalFileName: row.originalFileName ?? null,
          mimeType: row.mimeType,
          sizeBytes: Number(row.sizeBytes),
          isMain: row.isMain,
        },
        description: 'Удаление фотографии комнаты',
      });
    });

    try {
      await unlink(resolveRoomPhotoPath(row.filePath));
    } catch {
      /* файла может уже не быть — запись удалена, это главное */
    }

    return { data: { id: photoId } };
  }

  /** Фото комнаты для карточки: main-сначала, затем новые. */
  async listForRoom(roomId: string): Promise<RoomPhotoView[]> {
    const rows = await this.prisma.roomPhoto.findMany({
      where: { roomId },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'desc' }],
    });
    return rows.map(toView);
  }

  private async mustRoomExist(roomId: string): Promise<void> {
    const room = await this.prisma.room.findUnique({
      where: { id: roomId },
      select: { id: true },
    });
    if (!room) throw new NotFoundException('Комната не найдена.');
  }
}
