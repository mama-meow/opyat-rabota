import { Body, Controller, Get, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ROLE_ADMIN, ROLE_COMMANDANT } from '../../../shared/constants/roles';
import type { AuthUser } from '../../../shared/types/auth';
import { AuthService } from './auth.service';
// Обычные (не type) импорты DTO: нужен emitDecoratorMetadata для design:paramtypes
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';

/** Маршруты API §16.1. Глобальные guard'ы: JwtAuthGuard + RolesGuard. */
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto): Promise<{ data: unknown }> {
    return this.auth.login(dto);
  }

  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  @Get('me')
  me(@CurrentUser() user: AuthUser): { data: AuthUser } {
    return this.auth.me(user);
  }

  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ): Promise<{ data: { ok: boolean } }> {
    return this.auth.changePassword(user, dto);
  }

  @Roles(ROLE_ADMIN, ROLE_COMMANDANT)
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@CurrentUser() user: AuthUser): Promise<{ data: { ok: boolean } }> {
    return this.auth.logout(user);
  }
}
