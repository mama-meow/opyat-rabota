import { IsUUID } from 'class-validator';
import { IsDateOnly } from './date-only';

/**
 * POST /accommodations/relocate (API §16.8, §18.3): переселение.
 * `date` — первый день в новой комнате `[ПРИНЯТО: R-D-55]`;
 * `studentId` обязателен — у студента должно быть активное проживание.
 */
export class RelocateDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId!: string;

  @IsUUID(undefined, { message: 'Некорректный идентификатор новой комнаты.' })
  newRoomId!: string;

  @IsDateOnly('Дата переселения должна быть в формате YYYY-MM-DD.')
  date!: string;
}
