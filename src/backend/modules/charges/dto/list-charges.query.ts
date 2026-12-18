import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

/**
 * Query GET /charges (API §16.10): page, limit, sort (белый список — в
 * сервисе), `filter[studentId]`, `filter[type]`, `filter[paymentStatus]`
 * (вычисляемый: open|partial|paid), `dateFrom`/`dateTo` — по periodStart.
 */
export class ListChargesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  'filter[studentId]'?: string;

  @IsOptional()
  'filter[type]'?: string;

  @IsOptional()
  'filter[paymentStatus]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  @IsOptional()
  @IsDateOnly('dateFrom должна быть в формате YYYY-MM-DD.')
  dateFrom?: string;

  @IsOptional()
  @IsDateOnly('dateTo должна быть в формате YYYY-MM-DD.')
  dateTo?: string;

  @IsOptional()
  @IsString()
  sort?: string;
}
