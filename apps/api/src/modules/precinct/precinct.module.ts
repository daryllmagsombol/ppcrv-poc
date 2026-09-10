import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';
import { ParquetStatusService } from './parquet-status.service';
import { DiscrepancyStatusService } from './discrepancy-status.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService, ParquetStatusService, DiscrepancyStatusService],
  exports: [DiscrepancyStatusService, ParquetStatusService],
})
export class PrecinctModule {}
