import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service';

/**
 * Режим обслуживания (Э9, restore): пока `system.maintenance` = true,
 * мутации API блокируются (422). Разрешены: чтение (GET), вход/выход
 * (login/logout) и завершение/отмена restore (complete/abort) — иначе
 * maintenance нельзя снять. Роль при этом проверяет RolesGuard.
 */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const MAINTENANCE_ALLOW: RegExp[] = [
  /^\/api\/v1\/auth\/login$/,
  /^\/api\/v1\/auth\/logout$/,
  /^\/api\/v1\/backups\/[0-9a-fA-F-]{36}\/restore\/(complete|abort)$/,
];

@Injectable()
export class MaintenanceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<Request>();
    if (!MUTATING_METHODS.has(req.method)) return true;
    if (MAINTENANCE_ALLOW.some((pattern) => pattern.test(req.path))) return true;

    const row = await this.prisma.setting.findUnique({
      where: { key: 'system.maintenance' },
    });
    if (row === null || row.value !== true) return true;

    throw new UnprocessableEntityException(
      'Система временно недоступна: выполняется восстановление из резервной копии. Повторите попытку позже.',
    );
  }
}
