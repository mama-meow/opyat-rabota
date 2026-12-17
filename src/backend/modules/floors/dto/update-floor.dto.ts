import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** PATCH /floors/:id (API §16.6): частичный Create без `buildingId`. */
export class UpdateFloorDto {
  @Type(() => Number)
  @IsOptional()
  @IsInt({ message: 'Номер этажа должен быть целым числом.' })
  @Min(1, { message: 'Номер этажа не может быть меньше 1.' })
  @Max(500, { message: 'Номер этажа: не более 500.' })
  floorNumber?: number;

  @IsOptional()
  @IsString({ message: 'Название должно быть строкой.' })
  @MaxLength(100, { message: 'Название: не более 100 символов.' })
  name?: string;

  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(2000, { message: 'Описание: не более 2000 символов.' })
  description?: string;
}
