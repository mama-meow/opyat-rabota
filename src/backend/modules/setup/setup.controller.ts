import { Body, Controller, Get, Post } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';
import { SetupService } from './setup.service';
// Обычный (не type) импорт DTO: нужен emitDecoratorMetadata для design:paramtypes
import { CreateFirstAdminDto } from './dto/create-first-admin.dto';

/** Маршруты setup (API §16.1) — без токена, только пока нет пользователей. */
@Controller('setup')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Public()
  @Get('status')
  status(): ReturnType<SetupService['status']> {
    return this.setup.status();
  }

  @Public()
  @Post('first-admin')
  createFirstAdmin(@Body() dto: CreateFirstAdminDto): ReturnType<SetupService['createFirstAdmin']> {
    return this.setup.createFirstAdmin(dto);
  }
}
