import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

/**
 * Query GET /tariffs (API §16.9): page, limit, sort (белый список — в
 * сервисе), `filter[status]`, `filter[activeOn]` — дата действия тарифа.
 * Обе формы записи фильтра (§15).
 */
export class ListTariffsQueryDto {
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
  'filter[activeOn]'?: string;

  /** Индивидуальные тарифы студента (ТЗ §9.2, карточка студента). */
  @IsOptional()
  'filter[studentId]'?: string;

  @IsOptional()
  filter?: Record<string, string>;

  @IsOptional()
  @IsString()
  sort?: string;
}
