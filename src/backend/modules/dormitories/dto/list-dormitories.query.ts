import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Query GET /dormitories (API §16.4, §12–15): page, limit, search, sort.
 * Список небольшой, фильтров по API не предусмотрено.
 */
export class ListDormitoriesQueryDto {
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

  /** Сортировка `field:asc|desc`; белый список — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;
}
