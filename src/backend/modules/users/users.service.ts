import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { hash } from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors } from '../../database/db-errors';
import { withTransaction } from '../../database/transactions';
import { AuditService } from '../audit/audit.service';
import { isRoleCode, type RoleCode } from '../../../shared/constants/roles';
import type { UserView } from '../../../shared/types/auth';
import type { ListUsersQueryDto } from './dto/list-users.query';
import type { CreateUserDto } from './dto/create-user.dto';
import type { UpdateUserDto } from './dto/update-user.dto';
import type { ResetPasswordDto } from './dto/reset-password.dto';

const BCRYPT_ROUNDS = 10;

/** Снимки изменений для AuditLog.previousValues/newValues (JSON-совместимые типы). */
type JsonSnapshot = { [key: string]: string | number | boolean | null | undefined };

type UserWithRole = Prisma.UserGetPayload<{ include: { role: true } }>;

function toView(user: UserWithRole): UserView {
  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    role: user.role.code as RoleCode,
    isActive: user.isActive,
    lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  };
}

function filterValue(query: ListUsersQueryDto, key: 'role' | 'isActive'): string | undefined {
  const flat = query[`filter[${key}]`];
  if (flat !== undefined) return flat;
  return query.filter?.[key];
}

/**
 * Управление пользователями (API §16.2, только ADMIN).
 * Физического удаления нет; деактивация — R-D-38: запрет деактивации
 * последнего активного ADMIN (409) с транзакционной блокировкой
 * активных ADMIN-строк против конкурентных запросов.
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** GET /users — пагинация, search, filter[role], filter[isActive]. */
  async list(query: ListUsersQueryDto): Promise<{
    data: UserView[];
    meta: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const where: Prisma.UserWhereInput = {};
    const search = query.search?.trim();
    if (search) {
      where.OR = [
        { username: { contains: search, mode: 'insensitive' } },
        { fullName: { contains: search, mode: 'insensitive' } },
      ];
    }

    const role = filterValue(query, 'role');
    if (role !== undefined) {
      if (!isRoleCode(role)) {
        throw new BadRequestException('Некорректный фильтр роли.');
      }
      where.role = { code: role };
    }

    const isActiveRaw = filterValue(query, 'isActive');
    if (isActiveRaw !== undefined) {
      if (isActiveRaw !== 'true' && isActiveRaw !== 'false') {
        throw new BadRequestException('Некорректный фильтр isActive: ожидается true или false.');
      }
      where.isActive = isActiveRaw === 'true';
    }

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { role: true },
      }),
    ]);

    return {
      data: rows.map(toView),
      meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** POST /users — 201; пароль никогда не возвращается (API §16.2). */
  async create(
    dto: CreateUserDto,
    actorId: string,
  ): Promise<{ data: UserView }> {
    const role = await this.prisma.role.findUnique({ where: { code: dto.role } });
    if (!role) {
      throw new NotFoundException('Роль не найдена.');
    }
    const exists = await this.prisma.user.findUnique({ where: { username: dto.username } });
    if (exists) {
      throw new ConflictException('Пользователь с таким именем уже существует.');
    }

    const passwordHash = await hash(dto.password, BCRYPT_ROUNDS);
    const user = await withDbErrors(() =>
      this.prisma.user.create({
        data: {
          username: dto.username,
          passwordHash,
          fullName: dto.fullName ?? null,
          roleId: role.id,
        },
        include: { role: true },
      }),
    );

    await this.audit.log({
      userId: actorId,
      action: 'USER_CREATE',
      entityType: 'User',
      entityId: user.id,
      newValues: { username: user.username, role: dto.role, isActive: true },
      description: 'Создание пользователя',
    });

    return { data: toView(user) };
  }

  /** GET /users/:id. */
  async get(id: string): Promise<{ data: UserView }> {
    const user = await this.prisma.user.findUnique({ where: { id }, include: { role: true } });
    if (!user) {
      throw new NotFoundException('Пользователь не найден.');
    }
    return { data: toView(user) };
  }

  /**
   * PATCH /users/:id (fullName, roleId, isActive).
   * R-D-38: транзакция — сначала блокируются все активные ADMIN-строки
   * (FOR UPDATE), затем целевая; если изменение убирает последнего
   * активного ADMIN → 409. Единый порядок блокировок исключает deadlock
   * между конкурентными изменениями пользователей.
   */
  async update(id: string, dto: UpdateUserDto, actorId: string): Promise<{ data: UserView }> {
    if (dto.fullName === undefined && dto.roleId === undefined && dto.isActive === undefined) {
      throw new BadRequestException('Нет полей для обновления.');
    }

    const newRole = dto.roleId
      ? await this.prisma.role.findUnique({ where: { id: dto.roleId } })
      : null;
    if (dto.roleId && !newRole) {
      throw new NotFoundException('Роль не найдена.');
    }
    const adminRole = await this.prisma.role.findUnique({ where: { code: 'ADMIN' } });
    if (!adminRole) {
      throw new ConflictException('Роль ADMIN не найдена в справочнике.');
    }

    return withTransaction(this.prisma, async (tx) => {
      // 1) Блокировка всех активных ADMIN (порядок: adminSet → target).
      await tx.$queryRaw`
        SELECT id FROM "User"
         WHERE "roleId" = ${adminRole.id}::uuid AND "isActive" = true
           FOR UPDATE`;

      // 2) Блокировка целевой строки (последовательность едина для всех update).
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "User" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) {
        throw new NotFoundException('Пользователь не найден.');
      }

      const target = await tx.user.findUnique({ where: { id }, include: { role: true } });
      if (!target) {
        throw new NotFoundException('Пользователь не найден.');
      }

      const willBeActive = dto.isActive ?? target.isActive;
      const willBeAdmin = dto.roleId ? newRole?.code === 'ADMIN' : target.role.code === 'ADMIN';
      const removesActiveAdmin =
        target.isActive && target.role.code === 'ADMIN' && (!willBeActive || !willBeAdmin);
      if (removesActiveAdmin) {
        const activeAdmins = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "User"
           WHERE "roleId" = ${adminRole.id}::uuid AND "isActive" = true`;
        if (activeAdmins.length <= 1) {
          throw new ConflictException(
            'Нельзя деактивировать последнего активного администратора.',
          );
        }
      }

      const previousValues: JsonSnapshot = {};
      const newValues: JsonSnapshot = {};
      const data: Prisma.UserUpdateInput = {};
      if (dto.fullName !== undefined) {
        data.fullName = dto.fullName;
        previousValues.fullName = target.fullName;
        newValues.fullName = dto.fullName;
      }
      if (dto.roleId !== undefined) {
        data.role = { connect: { id: dto.roleId } };
        previousValues.role = target.role.code;
        newValues.role = newRole?.code;
      }
      if (dto.isActive !== undefined) {
        data.isActive = dto.isActive;
        previousValues.isActive = target.isActive;
        newValues.isActive = dto.isActive;
      }

      const updated = await tx.user.update({ where: { id }, data, include: { role: true } });

      await this.audit.logInTx(tx, {
        userId: actorId,
        action: 'USER_UPDATE',
        entityType: 'User',
        entityId: id,
        previousValues,
        newValues,
        description: dto.isActive === false ? 'Деактивация пользователя' : 'Изменение пользователя',
      });

      return { data: toView(updated) };
    });
  }

  /** POST /users/:id/reset-password: сброс + отзыв сессий (tokenVersion+1). */
  async resetPassword(
    id: string,
    dto: ResetPasswordDto,
    actorId: string,
  ): Promise<{ data: UserView }> {
    const passwordHash = await hash(dto.newPassword, BCRYPT_ROUNDS);

    return withTransaction(this.prisma, async (tx) => {
      const target = await tx.user.findUnique({ where: { id }, include: { role: true } });
      if (!target) {
        throw new NotFoundException('Пользователь не найден.');
      }
      const updated = await tx.user.update({
        where: { id },
        data: { passwordHash, tokenVersion: { increment: 1 } },
        include: { role: true },
      });
      await this.audit.logInTx(tx, {
        userId: actorId,
        action: 'USER_RESET_PASSWORD',
        entityType: 'User',
        entityId: id,
        description: 'Админ-сброс пароля, сессии отозваны (tokenVersion+1)',
      });
      return { data: toView(updated) };
    });
  }
}
