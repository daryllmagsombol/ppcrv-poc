import { Controller, Get, Query } from '@nestjs/common';
import { ParseHistoryService, LastUpdated, ParseRecord } from './parse-history.service';
import { Public } from '../auth/public.decorator';

@Public()
@Controller('api')
export class ParseHistoryController {
  constructor(private readonly parseHistory: ParseHistoryService) {}

  @Get('last-updated')
  async getLastUpdated(): Promise<LastUpdated | null> {
    return this.parseHistory.getLatestParse();
  }

  @Get('parse-history')
  async getHistory(@Query('limit') limit?: string): Promise<ParseRecord[]> {
    const parsedLimit = Number.parseInt(limit || '20', 10);
    return this.parseHistory.getHistory(Number.isNaN(parsedLimit) ? 20 : parsedLimit);
  }
}
