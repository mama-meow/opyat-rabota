import { IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const MONEY_MESSAGE =
  'Сумма должна быть положительным числом с максимум двумя знаками после точки.';

/**
 * POST /charges (API §16.10): ручное начисление (только A).
 * Проживание и период проверяются в сервисе; `tariffId` опционален
 * (снимок тарифа фиксируется в Charge, ТЗ §9.1).
 */
export class CreateChargeDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId!: string;

  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount!: string;

  @IsDateOnly('periodStart должна быть в формате YYYY-MM-DD.')
  periodStart!: string;

  @IsDateOnly('periodEnd должна быть в формате YYYY-MM-DD.')
  periodEnd!: string;

  @IsString({ message: 'Причина должна быть строкой.' })
  @Length(1, 500, { message: 'Причина: от 1 до 500 символов.' })
  reason!: string;

  @IsOptional()
  @IsUUID(undefined, { message: 'Некорректный идентификатор тарифа.' })
  tariffId?: string | null;
}
