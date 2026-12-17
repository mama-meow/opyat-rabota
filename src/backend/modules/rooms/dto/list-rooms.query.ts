import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { filterValue } from '../../../common/utils/query';

/**
 * Query GET /rooms (API §16.7): `filter[floorId]` и `filter[buildingId]`
 * (хотя бы один рекомендован), `filter[condition]`, `filter[occupancy]`,
 * search (номер), page, limit, sort. Обе формы записи фильтра.
 */
export class ListRoomsQueryDto {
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
  'filter[floorId]'?: string;

  @IsOptional()
  'filter[buildingId]'?: string;

  @IsOptional()
  'filter[condition]'?: string;

  @IsOptional()
  'filter[occupancy]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  /** Сортировка `field:asc|desc`; белый список — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;
}
