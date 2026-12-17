import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { RoomConditionValue } from '../../../../shared/types/structures';

/**
 * PATCH /rooms/:id (API §16.7): частичный Create без `floorId`
 * (перенос комнаты между этажами не предусмотрен).
 * `occupancy` не принимается — только вычисляется (защита §7.4 ТЗ).
 * `condition` — только AVAILABLE|MAINTENANCE|CLOSED `[D1]`;
 * блокировка заселения при MAINTENANCE/CLOSED проверяется в Э6 (§16.8).
 */
export class UpdateRoomDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Номер комнаты должен быть строкой.' })
  @Min(1, { message: 'Номер комнаты не может быть пустым.' })
  @MaxLength(20, { message: 'Номер комнаты: не более 20 символов.' })
  number?: string;

  @Type(() => Number)
  @IsOptional()
  @IsInt({ message: 'Вместимость должна быть целым числом.' })
  @Min(1, { message: 'Вместимость не может быть меньше 1.' })
  @Max(500, { message: 'Вместимость: не более 500.' })
  capacity?: number;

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
