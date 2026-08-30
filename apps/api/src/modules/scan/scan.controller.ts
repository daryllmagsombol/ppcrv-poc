import { Controller, Post, Get, Body, Query, Param } from '@nestjs/common';
import { ScanService } from './scan.service';
import { ScanCompareDto } from './dto/scan-compare.dto';
import { ScanParseDto } from './dto/scan-parse.dto';
import { ScanUploadDto } from './dto/scan-upload.dto';

@Controller('api/scan')
export class ScanController {
  constructor(private readonly scanService: ScanService) {}

  @Post('compare')
  async compare(@Body() dto: ScanCompareDto) {
    return this.scanService.compare(dto);
  }

  @Post('parse')
  async parse(@Body() dto: ScanParseDto) {
    return this.scanService.parse(dto);
  }

  @Post('upload')
  async upload(@Body() dto: ScanUploadDto) {
    return this.scanService.upload(dto);
  }

  @Get('history')
  async history(@Query('limit') limit?: string) {
    const parsed = limit ? Number.parseInt(limit, 10) : 50;
    const safeLimit = Number.isNaN(parsed) || parsed < 1 ? 50 : parsed;
    return this.scanService.getHistory(safeLimit);
  }

  @Get('precinct-status/:id')
  async precinctStatus(@Param('id') id: string) {
    return this.scanService.getPrecinctStatus(id);
  }

  @Get('precinct/:id/records')
  async precinctRecords(@Param('id') id: string) {
    return this.scanService.getPrecinctRecords(id);
  }
}
