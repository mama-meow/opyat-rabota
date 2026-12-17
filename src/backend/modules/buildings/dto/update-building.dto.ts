import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { BuildingStatusValue } from '../../../../shared/types/structures';

/**
 * PATCH /buildings/:id (API §16.5): частичный Create без `dormitoryId`
 * (перенос корпуса между общежитиями не предусмотрен).
 */
export class UpdateBuildingDto {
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

  @IsOptional()
  @IsIn(['ACTIVE', 'INACTIVE'], { message: 'Статус: ACTIVE или INACTIVE.' })
  status?: BuildingStatusValue;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(2000, { message: 'Описание: не более 2000 символов.' })
  description?: string;
}
