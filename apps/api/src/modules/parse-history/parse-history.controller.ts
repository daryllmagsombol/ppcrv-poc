import { Controller, Get, Query } from '@nestjs/common';
import { ParseHistoryService, LastUpdated, ParseRecord } from './parse-history.service';
import { Public } from '../auth/public.decorator';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../auth/auth.types';

@Controller('api')
export class ParseHistoryController {
  constructor(private readonly parseHistory: ParseHistoryService) {}

  // Consumed by public results/analytics pages — stays public.
  @Public()
  @Get('last-updated')
  async getLastUpdated(): Promise<LastUpdated | null> {
    return this.parseHistory.getLatestParse();
  }

  // ETL dashboard monitoring — admin only.
  @Roles(UserRole.ADMIN)
  @Get('parse-history')
  async getHistory(@Query('limit') limit?: string): Promise<ParseRecord[]> {
    const parsedLimit = Number.parseInt(limit || '20', 10);
    return this.parseHistory.getHistory(Number.isNaN(parsedLimit) ? 20 : parsedLimit);
  }
}
