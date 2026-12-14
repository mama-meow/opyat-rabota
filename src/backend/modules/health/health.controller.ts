import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { HealthData } from '../../../shared/types/health';
import { Public } from '../../common/decorators/public.decorator';
import { HealthService } from './health.service';

/**
 * GET /api/v1/health — без аутентификации (API_SPECIFICATION §16.19).
 * 200 при db=up; 503 при db=down; тело — `{ data: HealthData }` (§6).
 */
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<{ data: HealthData }> {
    const data = await this.health.getHealth();
    res.status(data.db === 'up' ? 200 : 503);
    return { data };
  }
}
