import { Module } from '@nestjs/common';
import { ParseHistoryService } from './parse-history.service';
import { ParseHistoryController } from './parse-history.controller';

@Module({
  controllers: [ParseHistoryController],
  providers: [ParseHistoryService],
  exports: [ParseHistoryService],
})
export class ParseHistoryModule {}
