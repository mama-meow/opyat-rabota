import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { hash } from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction } from '../../database/transactions';
import { AuditService } from '../audit/audit.service';
import type { RoleCode } from '../../../shared/constants/roles';
import type { SetupStatus, UserView } from '../../../shared/types/auth';
import type { CreateFirstAdminDto } from './dto/create-first-admin.dto';

const BCRYPT_ROUNDS = 10;

/**
 * Advisory-ключ транзакции: сериализует параллельные попытки создания
 * первого администратора (гонка двух запросов → второй получает 409).
 */
const SETUP_FIRST_ADMIN_LOCK = 730101;

/**
 * Setup первого запуска (API §16.1): работает только пока в БД нет
 * пользователей. Обвязка окном setup-wizard Electron — Э10 (R-D-37).
 */
@Injectable()
export class SetupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async status(): Promise<{ data: SetupStatus }> {
    const count = await this.prisma.user.count();
    return { data: { needsSetup: count === 0 } };
  }

  async createFirstAdmin(dto: CreateFirstAdminDto): Promise<{ data: UserView }> {
    const passwordHash = await hash(dto.password, BCRYPT_ROUNDS);

    const user = await withTransaction(this.prisma, async (tx) => {
      // ::text: Prisma не десериализует колонки типа void (P2010)
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(${SETUP_FIRST_ADMIN_LOCK})::text`;

      const count = await tx.user.count();
      if (count > 0) {
        throw new ConflictException('Первый администратор уже создан.');
      }

      const adminRole = await tx.role.findUnique({ where: { code: 'ADMIN' } });
      if (!adminRole) {
        throw new NotFoundException('Роль ADMIN не найдена. Выполните сид ролей.');
      }

      const created = await tx.user.create({
        data: {
          username: dto.username,
          passwordHash,
          fullName: dto.fullName ?? null,
          roleId: adminRole.id,
        },
        include: { role: true },
      });

      await this.audit.logInTx(tx, {
        userId: created.id,
        action: 'SETUP_FIRST_ADMIN',
        entityType: 'User',
        entityId: created.id,
        newValues: { username: created.username, role: 'ADMIN' satisfies RoleCode },
        description: 'Создание первого администратора (setup)',
      });

      return created;
    });

    return {
      data: {
        id: user.id,
        username: user.username,
        fullName: user.fullName,
        role: 'ADMIN',
        isActive: user.isActive,
        lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
        createdAt: user.createdAt.toISOString(),
        updatedAt: user.updatedAt.toISOString(),
      },
    };
  }
}
