import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { filterValue } from '../../../common/utils/query';

/**
 * Query GET /floors (API §16.6): `filter[buildingId]` обязателен;
 * page, limit, sort. Обе формы записи фильтра поддерживаются.
 */
export class ListFloorsQueryDto {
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
  'filter[buildingId]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  /** Сортировка `field:asc|desc`; белый список — в сервисе (§15). */
  @IsOptional()
  @IsString()
  sort?: string;

  /** Обязательный фильтр корпуса (API §16.6) → 400, если не передан. */
  requiredBuildingId(): string {
    const buildingId = filterValue(this, 'buildingId');
    if (!buildingId) {
      throw new BadRequestException(
        'Фильтр filter[buildingId] обязателен для списка этажей.',
      );
    }
    return buildingId;
  }
}
