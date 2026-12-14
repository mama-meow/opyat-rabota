import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../../database/prisma.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { RoleCode } from '../../../shared/constants/roles';

/** Полезная нагрузка JWT: sub = userId, role, tokenVersion (API §9). */
interface JwtPayload {
  sub: string;
  role: RoleCode;
  tokenVersion: number;
}

/**
 * Сверяет токен со свежей строкой User: существует, isActive,
 * tokenVersion совпадает (отзыв сессий — API §9/R-D-13).
 * Роль берётся из БД, а не из токена (роль может смениться).
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private readonly prisma: PrismaService) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: process.env.JWT_SECRET as string,
    });
  }

  async validate(payload: JwtPayload): Promise<AuthUser> {
    if (!payload?.sub) {
      throw new UnauthorizedException('Токен отсутствует, недействителен или истёк.');
    }
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: { role: true },
    });
    if (!user) {
      throw new UnauthorizedException('Токен отсутствует, недействителен или истёк.');
    }
    if (!user.isActive) {
      throw new UnauthorizedException('Учётная запись деактивирована.');
    }
    if (user.tokenVersion !== payload.tokenVersion) {
      throw new UnauthorizedException('Сессия завершена. Выполните вход повторно.');
    }
    return {
      id: user.id,
      username: user.username,
      fullName: user.fullName,
      role: user.role.code as RoleCode,
    };
  }
}
