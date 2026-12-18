import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { IsDateOnly } from '../../accommodations/dto/date-only';

const FORMATS = ['pdf', 'xlsx'] as const;

/**
 * Query предпросмотра и экспорта отчётов (API §16.16, ТЗ §10.1):
 * фильтры идентичны для обоих операций; валидация сочетаний
 * scope/type/фильтров — в сервисе (400/403).
 */
export class ReportQueryDto {
  @IsOptional()
  @IsString()
  @Length(1, 50)
  type?: string;

  @IsOptional()
  @IsDateOnly('dateFrom должна быть в формате YYYY-MM-DD.')
  dateFrom?: string;

  @IsOptional()
  @IsDateOnly('dateTo должна быть в формате YYYY-MM-DD.')
  dateTo?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  buildingId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 50)
  status?: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  groupId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  studentId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  sort?: string;
}

/** Query GET /reports/:scope/export: те же фильтры + обязательный format. */
export class ExportQueryDto extends ReportQueryDto {
  @IsIn(FORMATS, {
    message: 'Некорректный format экспорта. Допустимо: pdf, xlsx.',
  })
  format!: (typeof FORMATS)[number];
}
