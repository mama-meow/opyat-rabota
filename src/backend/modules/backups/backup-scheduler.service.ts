import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { getSettingDef, type BackupSchedule, type SettingDef } from '../settings/settings.constants';
import { BackupsService } from './backups.service';

/**
 * Планировщик автоматического резервного копирования (R-D-69, ТЗ §14):
 * настройка `backup.schedule` {enabled, time: HH:MM}; тик каждую минуту
 * (интервал — `DORMITORY_SCHEDULER_TICK_MS`, для тестов). Пропущенный
 * запуск выполняется при старте Backend (первый тик) — один AUTO-запуск
 * в сутки, без дублей; работа идёт пока Backend запущен.
 */
const DEFAULT_TICK_MS = 60_000;

@Injectable()
export class BackupSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BackupSchedulerService.name);
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly backups: BackupsService,
  ) {}

  onModuleInit(): void {
    const tickMs = Number(process.env.DORMITORY_SCHEDULER_TICK_MS);
    const interval =
      Number.isInteger(tickMs) && tickMs >= 100 ? tickMs : DEFAULT_TICK_MS;
    this.timer = setInterval(() => void this.tick(), interval);
    this.timer.unref?.();
    // Первый тик сразу: catch-up пропущенного запуска (R-D-69)
    void this.tick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const def = getSettingDef('backup.schedule') as SettingDef<BackupSchedule> | undefined;
      if (!def) return;
      const row = await this.prisma.setting.findUnique({
        where: { key: 'backup.schedule' },
      });
      const schedule = (row ? def.parse(row.value) : null) ?? def.defaultValue;
      if (!schedule.enabled) return;

      // Режим обслуживания (restore): запись заблокирована — авто-копии не запускаем
      const maintenance = await this.prisma.setting.findUnique({
        where: { key: 'system.maintenance' },
        select: { value: true },
      });
      if (maintenance?.value === true) return;

      const now = new Date();
      const [hh, mm] = schedule.time.split(':').map(Number);
      const scheduled = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate(),
        hh,
        mm,
        0,
        0,
      );
      if (now.getTime() < scheduled.getTime()) return; // сегодня ещё не наступило

      // Один AUTO-запуск в сутки: пропущенный выполняется при старте
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const existing = await this.prisma.backup.findFirst({
        where: { type: 'AUTO', startedAt: { gte: dayStart } },
        select: { id: true },
      });
      if (existing) return;

      await this.backups.create({ type: 'AUTO', actor: null });
    } catch (error) {
      // 422 «идёт другая операция» и прочее — планировщик не останавливаем
      this.logger.warn(`Планировщик резервного копирования: ${(error as Error).message}`);
    } finally {
      this.ticking = false;
    }
  }
}
