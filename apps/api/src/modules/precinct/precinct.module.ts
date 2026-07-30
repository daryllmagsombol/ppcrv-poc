import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService],
})
export class PrecinctModule {}
