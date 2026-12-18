import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

/**
 * Query GET /payments (API §16.11): page, limit, sort (белый список — в
 * сервисе), `filter[studentId]`, `filter[method]`, `filter[status]`,
 * `dateFrom`/`dateTo` — по paymentDate.
 */
export class ListPaymentsQueryDto {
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
  'filter[method]'?: string;

  @IsOptional()
  'filter[status]'?: string;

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
