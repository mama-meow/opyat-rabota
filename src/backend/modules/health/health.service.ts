import { Injectable } from '@nestjs/common';
import type { HealthData } from '../../../shared/types/health';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class HealthService {
  constructor(private readonly prisma: PrismaService) {}

  async getHealth(): Promise<HealthData> {
    let db: 'up' | 'down' = 'down';
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      db = 'up';
    } catch {
      db = 'down';
    }
    return {
      status: 'ok',
      db,
      version: process.env.APP_VERSION || '0.0.0',
    };
  }
}
