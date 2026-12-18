import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const MONEY_MESSAGE =
  'Сумма должна быть положительным числом с максимум двумя знаками после точки.';

class PaymentAllocationItemDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор начисления.' })
  chargeId!: string;

  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount!: string;
}

/**
 * POST /payments (API §16.11, §18.5): регистрация платежа (A/C).
 * `allocations` — ручной выбор начислений, только ADMIN (R-D-63);
 * без них — авто-FIFO (R-D-20).
 */
export class CreatePaymentDto {
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId!: string;

  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount!: string;

  @IsDateOnly('paymentDate должна быть в формате YYYY-MM-DD.')
  paymentDate!: string;

  @IsIn(['CASH', 'BANK_TRANSFER'], {
    message: 'paymentMethod: ожидается CASH или BANK_TRANSFER.',
  })
  paymentMethod!: 'CASH' | 'BANK_TRANSFER';

  @IsOptional()
  @IsDateOnly('relatedPeriodStart должна быть в формате YYYY-MM-DD.')
  relatedPeriodStart?: string | null;

  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @MaxLength(500, { message: 'Описание: не более 500 символов.' })
  description?: string | null;

  @IsOptional()
  @IsArray({ message: 'allocations должен быть массивом.' })
  @ArrayMaxSize(100, { message: 'Не более 100 распределений.' })
  @ValidateNested({ each: true })
  @Type(() => PaymentAllocationItemDto)
  allocations?: PaymentAllocationItemDto[];
}
