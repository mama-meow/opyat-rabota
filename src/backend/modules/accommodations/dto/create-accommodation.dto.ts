import { IsUUID } from 'class-validator';
import { IsDateOnly } from './date-only';

/**
 * POST /accommodations (API §16.8, ТЗ §8.1): заселение.
 * `checkOutDate`/`status` в DTO отсутствуют — выселение и статусы
 * меняются отдельными операциями; дата проверяется в сервисе (№8 ТЗ §8.1).
 */
export class CreateAccommodationDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId!: string;

  @IsUUID(undefined, { message: 'Некорректный идентификатор комнаты.' })
  roomId!: string;

  @IsDateOnly('Дата заселения должна быть в формате YYYY-MM-DD.')
  checkInDate!: string;
}
