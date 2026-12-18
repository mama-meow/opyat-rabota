import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const MONEY_MESSAGE =
  'Сумма должна быть положительным числом с максимум двумя знаками после точки.';

/**
 * POST /tariffs (API §16.9): создание тарифа.
 * `amount` — строка Decimal (R-D-57, без floating point); нулевая сумма
 * отклоняется в сервисе (400), здесь — только формат.
 */
export class CreateTariffDto {
  @IsString({ message: 'Название тарифа должно быть строкой.' })
  @Length(1, 200, { message: 'Название тарифа: от 1 до 200 символов.' })
  name!: string;

  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount!: string;

  @IsOptional()
  @IsIn(['MONTHLY'], { message: 'Поддерживается только периодичность MONTHLY.' })
  periodType?: 'MONTHLY';

  @IsDateOnly('validFrom должна быть в формате YYYY-MM-DD.')
  validFrom!: string;

  @IsOptional()
  @IsDateOnly('validTo должна быть в формате YYYY-MM-DD.')
  validTo?: string | null;

  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @Length(0, 500, { message: 'Описание: не более 500 символов.' })
  description?: string | null;

  /** Индивидуальный тариф (Q-FIN-04); без него — глобальный. */
  @IsOptional()
  @IsUUID(undefined, { message: 'Некорректный идентификатор студента.' })
  studentId?: string | null;

  @IsOptional()
  @IsBoolean({ message: 'isDefault должен быть булевым значением.' })
  isDefault?: boolean;
}
