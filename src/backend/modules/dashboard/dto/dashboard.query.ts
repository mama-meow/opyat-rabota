import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const CHART_TYPES = [
  'checkins',
  'occupancy',
  'payments',
  'chargesVsPayments',
] as const;

/**
 * Query GET /dashboard/charts (API §16.15): chart обязателен,
 * dateFrom/dateTo — YYYY-MM-DD (по умолчанию — последние 12 месяцев).
 */
export class ChartsQueryDto {
  @IsIn(CHART_TYPES, {
    message:
      'Неизвестный тип графика. Допустимо: checkins, occupancy, payments, chargesVsPayments.',
  })
  chart!: (typeof CHART_TYPES)[number];

  @IsOptional()
  @IsDateOnly('dateFrom должна быть в формате YYYY-MM-DD.')
  dateFrom?: string;

  @IsOptional()
  @IsDateOnly('dateTo должна быть в формате YYYY-MM-DD.')
  dateTo?: string;
}

/** Query GET /dashboard/recent (API §16.15): limit 1–50, по умолчанию 5. */
export class RecentQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
