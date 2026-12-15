import { IsDateString, IsOptional } from 'class-validator';

/** Query GET /students/:id/financial-history (API §16.3). */
export class FinancialHistoryQueryDto {
  @IsOptional()
  @IsDateString({}, { message: 'dateFrom должна быть в формате YYYY-MM-DD.' })
  dateFrom?: string;

  @IsOptional()
  @IsDateString({}, { message: 'dateTo должна быть в формате YYYY-MM-DD.' })
  dateTo?: string;
}
