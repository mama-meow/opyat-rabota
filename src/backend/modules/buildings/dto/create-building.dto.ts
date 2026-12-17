import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import type { BuildingStatusValue } from '../../../../shared/types/structures';

/**
 * POST /buildings (API §16.5): корпус принадлежит общежитию;
 * `floorCount` не принимается — выводится из Floor (R-D-32).
 */
export class CreateBuildingDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор общежития.' })
  dormitoryId!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Название должно быть строкой.' })
  @IsNotEmpty({ message: 'Название обязательно.' })
  @MaxLength(200, { message: 'Название: не более 200 символов.' })
  name!: string;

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
