import { IsOptional, IsString, Length, Matches } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const MONEY_MESSAGE =
  'Сумма должна быть положительным числом с максимум двумя знаками после точки.';

/**
 * PATCH /tariffs/:id (API §16.9): обновление создаёт новую версию
 * (старая закрывается — R-D-26/§16.9). Нечастые поля не передаются.
 */
export class UpdateTariffDto {
  @IsOptional()
  @IsString({ message: 'Название тарифа должно быть строкой.' })
  @Length(1, 200, { message: 'Название тарифа: от 1 до 200 символов.' })
  name?: string;

  @IsOptional()
  @Matches(/^\d{1,9}(\.\d{1,2})?$/, { message: MONEY_MESSAGE })
  amount?: string;

  @IsOptional()
  @IsDateOnly('validFrom должна быть в формате YYYY-MM-DD.')
  validFrom?: string;

  @IsOptional()
  @IsDateOnly('validTo должна быть в формате YYYY-MM-DD.')
  validTo?: string | null;

  @IsOptional()
  @IsString({ message: 'Описание должно быть строкой.' })
  @Length(0, 500, { message: 'Описание: не более 500 символов.' })
  description?: string | null;
}
