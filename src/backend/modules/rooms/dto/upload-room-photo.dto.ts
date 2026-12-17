import { Transform } from 'class-transformer';
import {
  IsBase64,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** MIME фотографий комнат (R-D-36/R-D-50): png/jpeg/webp. */
export const ALLOWED_ROOM_PHOTO_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AllowedRoomPhotoMime = (typeof ALLOWED_ROOM_PHOTO_MIME_TYPES)[number];

/** Лимит файла (R-D-36): изображения ≤ 10 МБ. */
export const MAX_ROOM_PHOTO_BYTES = 10 * 1024 * 1024;

/**
 * POST /rooms/:id/photos (API §16.7, R-D-42/R-D-47): единый механизм
 * JSON+base64 через IPC-мост (не multipart). Ошибки: 413 размер,
 * 400 тип/сигнатура/имя.
 */
export class UploadRoomPhotoDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Имя файла должно быть строкой.' })
  @IsNotEmpty({ message: 'Имя файла обязательно.' })
  @MaxLength(200, { message: 'Имя файла: не более 200 символов.' })
  originalFileName!: string;

  @IsIn(ALLOWED_ROOM_PHOTO_MIME_TYPES, {
    message: 'Допустимые типы фото: image/png, image/jpeg, image/webp.',
  })
  mimeType!: AllowedRoomPhotoMime;

  @IsString({ message: 'Данные файла должны быть строкой base64.' })
  @IsNotEmpty({ message: 'Пустые данные файла.' })
  @IsBase64({}, { message: 'Данные файла должны быть корректным base64.' })
  data!: string;

  @IsOptional()
  @IsBoolean({ message: 'isMain должен быть булевым значением.' })
  isMain?: boolean;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(500, { message: 'Описание: не более 500 символов.' })
  description?: string;
}
