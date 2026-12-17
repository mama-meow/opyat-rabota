import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * PATCH /dormitories/:id (API §16.4): все поля опциональны;
 * пустое тело → 400 «нет полей» (проверка в сервисе).
 */
export class UpdateDormitoryDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Название должно быть строкой.' })
  @MinLength(1, { message: 'Название не может быть пустым.' })
  @MaxLength(200, { message: 'Название: не более 200 символов.' })
  name?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Адрес должен быть строкой.' })
  @MaxLength(500, { message: 'Адрес: не более 500 символов.' })
  address?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(2000, { message: 'Описание: не более 2000 символов.' })
  description?: string;
}
