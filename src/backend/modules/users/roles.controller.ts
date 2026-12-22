import { Controller, Get } from '@nestjs/common';
import { Roles } from '../../common/decorators/roles.decorator';
import { ROLE_ADMIN } from '../../../shared/constants/roles';
import { PrismaService } from '../../database/prisma.service';
import type { RoleCode } from '../../../shared/constants/roles';

/** Строка справочника ролей (DATABASE_DESIGN §8.1). */
export interface RoleView {
  id: string;
  code: RoleCode;
  name: string;
  description: string | null;
}

/**
 * GET /roles (API §16.2): справочник ролей для управления пользователями.
 * Нужен UI для смены роли (PATCH /users/:id принимает `roleId` — UUID),
 * поэтому добавлен как чтение без бизнес-логики; только ADMIN.
 */
@Controller('roles')
@Roles(ROLE_ADMIN)
export class RolesController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  async list(): Promise<{ data: RoleView[] }> {
    const rows = await this.prisma.role.findMany({ orderBy: { code: 'asc' } });
    return {
      data: rows.map((row) => ({
        id: row.id,
        code: row.code as RoleCode,
        name: row.name,
        description: row.description,
      })),
    };
  }
}
