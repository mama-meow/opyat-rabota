import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const MONEY_MESSAGE =
  'Сумма должна быть положительным числом с максимум двумя знаками после точки.';

const ADJUSTMENT_TYPES = [
  'CHARGE_CORRECTION',
  'PAYMENT_CANCELLATION',
  'REFUND',
  'WRITE_OFF',
  'PAYMENT_REALLOCATION',
] as const;

/**
 * POST /financial-adjustments (API §16.12, §18.6): корректировка (только A).
 * Связи тип↔ссылка проверяются в сервисе (R-D-65): CHARGE_CORRECTION/
 * WRITE_OFF → chargeId; PAYMENT_CANCELLATION/REFUND → paymentId;
 * PAYMENT_REALLOCATION → paymentId + chargeId (целевое начисление).
 */
export class CreateAdjustmentDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId!: string;

  @IsIn(ADJUSTMENT_TYPES, { message: 'Некорректный тип корректировки.' })
  type!: (typeof ADJUSTMENT_TYPES)[number];

  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount!: string;

  @IsOptional()
  @IsUUID(undefined, { message: 'Некорректный идентификатор начисления.' })
  chargeId?: string | null;

  @IsOptional()
  @IsUUID(undefined, { message: 'Некорректный идентификатор платежа.' })
  paymentId?: string | null;

  @IsString({ message: 'Причина должна быть строкой.' })
  @Length(1, 500, { message: 'Причина: от 1 до 500 символов.' })
  reason!: string;

  @IsDateOnly('adjustmentDate должна быть в формате YYYY-MM-DD.')
  adjustmentDate!: string;
}
