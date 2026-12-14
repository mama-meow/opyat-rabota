import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Query GET /users: page, limit, search, filter[role], filter[isActive]
 * (API §16.2, §12–14). Поддерживаются обе формы записи фильтра:
 * `filter[role]=ADMIN` (плоская) и `?filter[role]=…` → вложенный объект.
 */
export class ListUsersQueryDto {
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

  /** Фильтры: плоские ключи `filter[role]` либо вложенный объект `filter`. */
  @IsOptional()
  'filter[role]'?: string;

  @IsOptional()
  'filter[isActive]'?: string;

  @IsOptional()
  filter?: Record<string, string>;
}
