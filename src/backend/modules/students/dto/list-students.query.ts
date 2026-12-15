import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

/**
 * Query GET /students (API §16.3, §12–15):
 * page, limit, search, filter[status], filter[living], filter[buildingId], sort.
 * Поддерживаются обе формы записи фильтра (плоская/вложенная), как в GET /users.
 */
export class ListStudentsQueryDto {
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
  'filter[status]'?: string;

  @IsOptional()
  'filter[living]'?: string;

  @IsOptional()
  'filter[buildingId]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  /** Сортировка `field:asc|desc`; белый список полей — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;
}
