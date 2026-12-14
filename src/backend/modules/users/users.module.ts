import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

/** Управление пользователями (API §16.2). */
@Module({
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
