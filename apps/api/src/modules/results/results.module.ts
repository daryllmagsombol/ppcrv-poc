import { Module } from '@nestjs/common';
import { ResultsController } from './results.controller';
import { EventsController } from './events.controller';
import { ResultsService } from './results.service';
import { ResultsCacheService } from './results-cache.service';

@Module({
  controllers: [ResultsController, EventsController],
  providers: [ResultsService, ResultsCacheService],
})
export class ResultsModule {}