import { Module } from '@nestjs/common';
import { PrecinctModule } from '../precinct/precinct.module';
import { ErDashboardController } from './er-dashboard.controller';
import { ErDashboardService } from './er-dashboard.service';

@Module({
  imports: [PrecinctModule],
  controllers: [ErDashboardController],
  providers: [ErDashboardService],
})
export class ErDashboardModule {}
