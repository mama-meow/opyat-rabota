import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsDateOnly } from './date-only';

/**
 * Query GET /accommodations (API §16.8, §12–15): page, limit, sort
 * (белый список полей — в сервисе), `filter[status]`, `filter[studentId]`,
 * `filter[roomId]`, `filter[buildingId]`, `dateFrom`/`dateTo` — по дате
 * заселения (checkInDate). Обе формы записи фильтра.
 */
export class ListAccommodationsQueryDto {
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
  'filter[status]'?: string;

  @IsOptional()
  'filter[studentId]'?: string;

  @IsOptional()
  'filter[roomId]'?: string;

  @IsOptional()
  'filter[buildingId]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  @IsOptional()
  @IsDateOnly('dateFrom должна быть в формате YYYY-MM-DD.')
  dateFrom?: string;

  @IsOptional()
  @IsDateOnly('dateTo должна быть в формате YYYY-MM-DD.')
  dateTo?: string;

  /** Сортировка `field:asc|desc`; белый список полей — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;
}
