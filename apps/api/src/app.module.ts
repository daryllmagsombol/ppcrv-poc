import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ResultsModule } from './modules/results/results.module';
import { ScanModule } from './modules/scan/scan.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { RedisModule } from './modules/redis/redis.module';
import { PrecinctModule } from './modules/precinct/precinct.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { ParseHistoryModule } from './modules/parse-history/parse-history.module';
import { HealthModule } from './modules/health/health.module';
import { EtlModule } from './modules/etl/etl.module';
import { ErDashboardModule } from './modules/er-dashboard/er-dashboard.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    AuthModule,
    UsersModule,
    ResultsModule,
    ScanModule,
    AnalyticsModule,
    RedisModule,
    PrecinctModule,
    ParseHistoryModule,
    EtlModule,
    ErDashboardModule,
    HealthModule,
  ],
})
export class AppModule {}
