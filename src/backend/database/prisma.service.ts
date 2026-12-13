import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

/**
 * Prisma Client только для Backend (ARCHITECTURE §7.2).
 * Подключение ленивое: при недоступной БД health отдаёт db=down,
 * а приложение не падает при старте (КП-1).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
    } catch {
      // БД недоступна — health отдаст db=down, приложение продолжает работу
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
