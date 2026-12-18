import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

/**
 * Параметры :year/:month (API §16.13): числа в допустимых диапазонах.
 * Невалидные значения — 400 (ValidationPipe).
 */
export class PeriodParamsDto {
  @Type(() => Number)
  @IsInt({ message: 'year должен быть целым числом.' })
  @Min(2000, { message: 'year: от 2000.' })
  @Max(2100, { message: 'year: до 2100.' })
  year!: number;

  @Type(() => Number)
  @IsInt({ message: 'month должен быть целым числом.' })
  @Min(1, { message: 'month: от 1 до 12.' })
  @Max(12, { message: 'month: от 1 до 12.' })
  month!: number;
}
