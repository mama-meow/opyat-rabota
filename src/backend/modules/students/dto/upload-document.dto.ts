import { Transform } from 'class-transformer';
import { IsBase64, IsIn, IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

/** MIME, допустимые для документов студентов (R-D-36: png/jpeg/webp/pdf ≤ 10 МБ). */
export const ALLOWED_DOCUMENT_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'application/pdf',
] as const;

export type AllowedDocumentMimeType = (typeof ALLOWED_DOCUMENT_MIME_TYPES)[number];

/**
 * POST /students/:id/documents — только ADMIN (R-D-43).
 * Транспорт — JSON + base64 через IPC-мост (R-D-42), не multipart.
 */
export class UploadStudentDocumentDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Имя файла обязательно.' })
  @IsNotEmpty({ message: 'Имя файла обязательно.' })
  @MaxLength(200, { message: 'Имя файла: не более 200 символов.' })
  originalFileName!: string;

  @IsIn(ALLOWED_DOCUMENT_MIME_TYPES, {
    message: 'Недопустимый тип файла: разрешены png, jpeg, webp, pdf.',
  })
  mimeType!: AllowedDocumentMimeType;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(500, { message: 'Описание: не более 500 символов.' })
  description?: string;

  @IsString({ message: 'Содержимое файла обязательно.' })
  @IsBase64()
  data!: string;
}
