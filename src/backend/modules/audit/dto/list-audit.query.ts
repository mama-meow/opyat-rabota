import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

/**
 * Query GET /audit-logs (API §16.17): page, limit, фильтры в форме
 * `filter[action]` (плоской или вложенной после разбора query string),
 * dateFrom/dateTo. Только чтение — изменение и удаление журнала через
 * API отсутствуют (ТЗ §12).
 */
export class ListAuditQueryDto {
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
  @IsString()
  'filter[action]'?: string;

  @IsOptional()
  @IsString()
  'filter[entityType]'?: string;

  @IsOptional()
  @IsString()
  'filter[entityId]'?: string;

  @IsOptional()
  @IsString()
  'filter[userId]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  @IsOptional()
  @IsDateOnly('dateFrom должна быть в формате YYYY-MM-DD.')
  dateFrom?: string;

  @IsOptional()
  @IsDateOnly('dateTo должна быть в формате YYYY-MM-DD.')
  dateTo?: string;
}
