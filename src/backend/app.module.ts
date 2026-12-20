import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { DatabaseModule } from './database/database.module';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { MaintenanceGuard } from './common/guards/maintenance.guard';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { HealthModule } from './modules/health/health.module';
import { SetupModule } from './modules/setup/setup.module';
import { StudentsModule } from './modules/students/students.module';
import { UsersModule } from './modules/users/users.module';
import { DormitoriesModule } from './modules/dormitories/dormitories.module';
import { BuildingsModule } from './modules/buildings/buildings.module';
import { FloorsModule } from './modules/floors/floors.module';
import { RoomsModule } from './modules/rooms/rooms.module';
import { AccommodationsModule } from './modules/accommodations/accommodations.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { TariffsModule } from './modules/tariffs/tariffs.module';
import { ChargesModule } from './modules/charges/charges.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { FinancialAdjustmentsModule } from './modules/financial-adjustments/financial-adjustments.module';
import { FinancePeriodsModule } from './modules/finance-periods/finance-periods.module';
import { FinanceAnalyticsModule } from './modules/finance/finance-analytics.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { ReportsModule } from './modules/reports/reports.module';
import { SettingsModule } from './modules/settings/settings.module';
import { BackupsModule } from './modules/backups/backups.module';

/**
 * Глобальные guard'ы (API §10): JwtAuthGuard — каждый маршрут, кроме
 * @Public (login, health, setup); RolesGuard — по @Roles.
 */
@Module({
  imports: [
    DatabaseModule,
    AuditModule,
    HealthModule,
    AuthModule,
    UsersModule,
    StudentsModule,
    DormitoriesModule,
    BuildingsModule,
    FloorsModule,
    RoomsModule,
    AccommodationsModule,
    SetupModule,
    IdempotencyModule,
    TariffsModule,
    ChargesModule,
    PaymentsModule,
    FinancialAdjustmentsModule,
    FinancePeriodsModule,
    FinanceAnalyticsModule,
    DashboardModule,
    ReportsModule,
    SettingsModule,
    BackupsModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    // Режим обслуживания restore (Э9): мутации → 422, кроме login/logout
    // и complete/abort восстановления
    { provide: APP_GUARD, useClass: MaintenanceGuard },
    // Полнота журнала действий (ТЗ §12): мутация без ручного аудита →
    // резервное событие API_MUTATION (Э9)
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
