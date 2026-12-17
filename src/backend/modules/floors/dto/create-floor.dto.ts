import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/**
 * POST /floors (API §16.6): этаж принадлежит корпусу; номер уникален
 * в пределах корпуса (409 — проверка в сервисе); `floorNumber ≥ 1` (CHECK БД).
 */
export class CreateFloorDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор корпуса.' })
  buildingId!: string;

  @Type(() => Number)
  @IsInt({ message: 'Номер этажа должен быть целым числом.' })
  @Min(1, { message: 'Номер этажа не может быть меньше 1.' })
  @Max(500, { message: 'Номер этажа: не более 500.' })
  floorNumber!: number;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Название должно быть строкой.' })
  @MaxLength(100, { message: 'Название: не более 100 символов.' })
  name?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(2000, { message: 'Описание: не более 2000 символов.' })
  description?: string;
}
