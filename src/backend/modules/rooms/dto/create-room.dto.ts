import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { RoomConditionValue } from '../../../../shared/types/structures';

/**
 * POST /rooms (API §16.7): комната принадлежит этажу; `number` уникален
 * в пределах этажа (409 — проверка в сервисе); `capacity ≥ 1` (CHECK БД).
 * `occupancy` НЕ входит в DTO — занятость вычисляется Backend'ом (защита
 * §7.4 ТЗ): попытка передать поле отсекается forbidNonWhitelisted → 400.
 * `condition` — только AVAILABLE|MAINTENANCE|CLOSED `[D1]`.
 */
export class CreateRoomDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор этажа.' })
  floorId!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Номер комнаты должен быть строкой.' })
  @IsNotEmpty({ message: 'Номер комнаты обязателен.' })
  @MaxLength(20, { message: 'Номер комнаты: не более 20 символов.' })
  number!: string;

  @Type(() => Number)
  @IsInt({ message: 'Вместимость должна быть целым числом.' })
  @Min(1, { message: 'Вместимость не может быть меньше 1.' })
  @Max(500, { message: 'Вместимость: не более 500.' })
  capacity!: number;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Тип комнаты должен быть строкой.' })
  @MaxLength(50, { message: 'Тип комнаты: не более 50 символов.' })
  roomType?: string;

  @IsOptional()
  @IsIn(['AVAILABLE', 'MAINTENANCE', 'CLOSED'], {
    message: 'Состояние: AVAILABLE, MAINTENANCE или CLOSED.',
  })
  condition?: RoomConditionValue;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(2000, { message: 'Описание: не более 2000 символов.' })
  description?: string;
}
