import { Controller, Get, Param, Query, StreamableFile } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { ReportsService } from './reports.service';
import { ExportQueryDto, ReportQueryDto } from './dto/report.query';

/**
 * Отчёты (API §16.16, ТЗ §10): предпросмотр JSON и экспорт PDF/XLSX.
 * Права на типы отчётов проверяются на Backend (R-D-66):
 * A — все; C — students{all,residents}, rooms{list,occupancy},
 * accommodations; finance — только A (R-D-59).
 * Транспорт экспорта — отдельный IPC Main→Backend (R-D-68),
 * здесь — HTTP-эндпоинт, отдаем StreamableFile (без бинарника в JSON).
 */
@Controller('reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  /** GET /reports/:scope — предпросмотр { columns, rows, meta }. */
  @Get(':scope')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  preview(
    @Param('scope') scope: string,
    @Query() query: ReportQueryDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.service.preview(scope, query, user);
  }

  /** GET /reports/:scope/export?format=pdf|xlsx — файл с фильтрами (ТЗ §10.1). */
  @Get(':scope/export')
  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  async export(
    @Param('scope') scope: string,
    @Query() query: ExportQueryDto,
    @CurrentUser() user: AuthUser,
  ): Promise<StreamableFile> {
    const result = await this.service.export(scope, query, user);
    return new StreamableFile(result.buffer, {
      type: result.contentType,
      disposition: `attachment; filename="${result.filename}"`,
    });
  }
}
