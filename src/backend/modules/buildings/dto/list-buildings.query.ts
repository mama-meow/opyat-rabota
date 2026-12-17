import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Query GET /buildings (API §16.5, §12–15): page, limit, search,
 * filter[dormitoryId], filter[status] (обе формы записи фильтра).
 */
export class ListBuildingsQueryDto {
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
  search?: string;

  @IsOptional()
  'filter[dormitoryId]'?: string;

  @IsOptional()
  'filter[status]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  /** Сортировка `field:asc|desc`; белый список — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;
}
