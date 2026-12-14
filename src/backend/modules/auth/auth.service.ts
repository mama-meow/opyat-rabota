import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { compare, hash } from 'bcryptjs';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, LoginResult } from '../../../shared/types/auth';
import type { RoleCode } from '../../../shared/constants/roles';
import type { LoginDto } from './dto/login.dto';
import type { ChangePasswordDto } from './dto/change-password.dto';

/** Срок жизни токена: 12 часов (Q-TECH-04/R-D-13). */
export const TOKEN_TTL_SECONDS = 12 * 60 * 60;

/** Раунды bcryptjs (Q-TECH-01/R-D-11). */
const BCRYPT_ROUNDS = 10;

/** Единое сообщение об ошибке входа — без деталей (API §16.1). */
const LOGIN_FAILED_MESSAGE = 'Неверное имя пользователя или пароль.';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  /** POST /auth/login → { data: LoginResult }. */
  async login(dto: LoginDto): Promise<{ data: LoginResult }> {
    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
      include: { role: true },
    });

    const passwordOk = user ? await compare(dto.password, user.passwordHash) : false;
    if (!user || !passwordOk) {
      await this.audit.log({
        userId: user?.id ?? null,
        action: 'AUTH_LOGIN',
        entityType: 'User',
        entityId: user?.id ?? null,
        newValues: { username: dto.username, success: false },
        description: 'Неудачный вход',
      });
      throw new UnauthorizedException(LOGIN_FAILED_MESSAGE);
    }

    if (!user.isActive) {
      await this.audit.log({
        userId: user.id,
        action: 'AUTH_LOGIN',
        entityType: 'User',
        entityId: user.id,
        newValues: { username: user.username, success: false },
        description: 'Вход в деактивированную учётную запись',
      });
      throw new ForbiddenException('Учётная запись деактивирована.');
    }

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    const accessToken = await this.jwt.signAsync({
      sub: user.id,
      role: user.role.code,
      tokenVersion: user.tokenVersion,
    });

    await this.audit.log({
      userId: user.id,
      action: 'AUTH_LOGIN',
      entityType: 'User',
      entityId: user.id,
      newValues: { username: user.username, success: true },
      description: 'Успешный вход',
    });

    return {
      data: {
        accessToken,
        expiresIn: TOKEN_TTL_SECONDS,
        user: {
          id: user.id,
          username: user.username,
          fullName: user.fullName,
          role: user.role.code as RoleCode,
        },
      },
    };
  }

  /** GET /auth/me — пользователь из свежей строки БД (через JwtStrategy). */
  me(user: AuthUser): { data: AuthUser } {
    return { data: user };
  }

  /**
   * POST /auth/change-password: инкремент tokenVersion отзывает
   * все старые токены (API §9, КП-3).
   */
  async changePassword(
    authUser: AuthUser,
    dto: ChangePasswordDto,
  ): Promise<{ data: { ok: boolean } }> {
    const user = await this.prisma.user.findUnique({ where: { id: authUser.id } });
    if (!user) {
      throw new UnauthorizedException('Пользователь не найден.');
    }

    const currentOk = await compare(dto.currentPassword, user.passwordHash);
    if (!currentOk) {
      throw new UnauthorizedException('Неверный текущий пароль.');
    }

    const passwordHash = await hash(dto.newPassword, BCRYPT_ROUNDS);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });

    await this.audit.log({
      userId: user.id,
      action: 'AUTH_CHANGE_PASSWORD',
      entityType: 'User',
      entityId: user.id,
      description: 'Смена собственного пароля, сессии отозваны (tokenVersion+1)',
    });

    return { data: { ok: true } };
  }

  /** POST /auth/logout — клиентская инвалидация + audit (API §16.1). */
  async logout(user: AuthUser): Promise<{ data: { ok: boolean } }> {
    await this.audit.log({
      userId: user.id,
      action: 'AUTH_LOGOUT',
      entityType: 'User',
      entityId: user.id,
      description: 'Выход из системы',
    });
    return { data: { ok: true } };
  }
}
