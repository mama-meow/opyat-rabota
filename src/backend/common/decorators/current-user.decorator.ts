import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '../../../shared/types/auth';

/** Параметр-декоратор: пользователь, установленный JwtAuthGuard/JwtStrategy. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const request = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    return request.user as AuthUser;
  },
);
