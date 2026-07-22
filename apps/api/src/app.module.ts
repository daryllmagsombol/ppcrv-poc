import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ResultsModule } from './modules/results/results.module';
import { ScanModule } from './modules/scan/scan.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { RedisModule } from './modules/redis/redis.module';
import { PrecinctModule } from './modules/precinct/precinct.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ResultsModule,
    ScanModule,
    AnalyticsModule,
    RedisModule,
    PrecinctModule,
  ],
})
export class AppModule {}
