import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { loadEnv } from './config/env';

async function bootstrap(): Promise<void> {
  let env;
  try {
    env = loadEnv();
  } catch (e) {
    console.error(`[Backend] ${(e as Error).message}`);
    process.exit(1);
    return;
  }

  process.env.APP_VERSION = env.version;

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  app.enableShutdownHooks();

  try {
    await app.listen(env.port, env.host);
    console.log(`[Backend] запущен: http://${env.host}:${env.port}/api/v1 (v${env.version})`);
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    if (err?.code === 'EADDRINUSE') {
      console.error(
        `[Backend] Не удалось запустить: порт ${env.port} уже занят. ` +
          `Закройте программу, которая использует этот порт, и повторите попытку.`,
      );
    } else {
      console.error(`[Backend] Не удалось запустить: ${err?.message || String(e)}`);
    }
    process.exit(1);
  }
}

void bootstrap();
