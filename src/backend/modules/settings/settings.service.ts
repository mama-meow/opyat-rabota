import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { withTransaction } from '../../database/transactions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { SettingItem } from '../../../shared/types/settings';
import { getSettingDef, SETTINGS_DEFS } from './settings.constants';

/**
 * Настройки (API §16.19, ТЗ §14): только whitelist-ключи, значения
 * валидируются на Backend, PATCH — только ADMIN (RolesGuard), запись
 * аудита SETTINGS_UPDATE. Чтение значения другими сервисами — getValue.
 */
@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Все настройки из whitelist: строка БД или значение по умолчанию. */
  async list(): Promise<{ data: SettingItem[] }> {
    const rows = await this.prisma.setting.findMany({
      where: { key: { in: SETTINGS_DEFS.map((def) => def.key) } },
    });
    const byKey = new Map(rows.map((row) => [row.key, row]));

    const data = SETTINGS_DEFS.map((def) => {
      const row = byKey.get(def.key);
      const parsed = row ? def.parse(row.value) : null;
      return {
        key: def.key,
        // повреждённое значение в БД не показываем (валидация при PATCH)
        value: parsed ?? def.defaultValue,
        description: def.description,
        updatedAt: row && parsed !== null ? row.updatedAt.toISOString() : null,
      } satisfies SettingItem;
    });

    return { data };
  }

  /** Одна настройка; неизвестный ключ → 404. */
  async get(key: string): Promise<{ data: SettingItem }> {
    const def = getSettingDef(key);
    if (!def) throw new NotFoundException(`Настройка «${key}» не найдена.`);

    const row = await this.prisma.setting.findUnique({ where: { key } });
    const parsed = row ? def.parse(row.value) : null;
    return {
      data: {
        key: def.key,
        value: parsed ?? def.defaultValue,
        description: def.description,
        updatedAt: row && parsed !== null ? row.updatedAt.toISOString() : null,
      },
    };
  }

  /**
   * Обновление: строгая валидация значения по ключу, upsert, аудит
   * атомарно с изменением (R-D-38). Readonly-ключи → 400.
   */
  async update(key: string, value: unknown, actor: AuthUser): Promise<{ data: SettingItem }> {
    const def = getSettingDef(key);
    if (!def) throw new NotFoundException(`Настройка «${key}» не найдена.`);
    if (def.readonly) {
      throw new BadRequestException(
        `Настройка «${key}» доступна только для чтения.`,
      );
    }

    const parsed = def.parse(value);
    if (parsed === null) {
      throw new BadRequestException(
        `Недопустимое значение настройки «${key}»: ${describeExpected(def.key)}.`,
      );
    }

    const previous = await this.prisma.setting.findUnique({ where: { key } });
    const previousParsed = previous ? def.parse(previous.value) : null;

    await withTransaction(this.prisma, async (tx) => {
      await tx.setting.upsert({
        where: { key },
        create: {
          key,
          value: parsed as Prisma.InputJsonValue,
          description: def.description,
          updatedBy: actor.id,
        },
        update: {
          value: parsed as Prisma.InputJsonValue,
          description: def.description,
          updatedBy: actor.id,
        },
      });

      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'SETTINGS_UPDATE',
        entityType: 'Setting',
        entityId: previous?.id ?? null,
        previousValues:
          previousParsed === null ? undefined : { key, value: previousParsed },
        newValues: { key, value: parsed },
        description: `Изменение настройки «${key}»`,
      });
    });

    return this.get(key);
  }

  /**
   * Текущее значение ключа (для других модулей, например планировщика
   * бэкапов): строка БД либо default; повреждённое значение → default.
   */
  async getValue<T>(key: string, parse: (value: unknown) => T | null, fallback: T): Promise<T> {
    const row = await this.prisma.setting.findUnique({ where: { key } });
    if (!row) return fallback;
    return parse(row.value) ?? fallback;
  }
}

/** Подсказка ожидаемого формата для сообщения об ошибке (по-русски). */
function describeExpected(key: string): string {
  switch (key) {
    case 'finance.partialMonthPolicy':
      return 'ожидается proportional или full';
    case 'backup.schedule':
      return 'ожидается объект { enabled: boolean, time: "HH:MM" }';
    default:
      return 'значение не соответствует формату настройки';
  }
}
