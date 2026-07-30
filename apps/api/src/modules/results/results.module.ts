import { Module } from '@nestjs/common';
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';
import { ResultsCacheService } from './results-cache.service';

@Module({
  controllers: [ResultsController],
  providers: [ResultsService, ResultsCacheService],
})
export class ResultsModule {}