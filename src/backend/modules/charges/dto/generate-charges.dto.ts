import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

/**
 * POST /charges/generate (API §16.10): календарный месяц.
 * Проверка «только завершённые месяцы» (R-D-60) — в сервисе → 422.
 */
export class GenerateChargesDto {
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
