import { Controller, Get, Post, Body, Query, UsePipes, ValidationPipe } from '@nestjs/common';
import { EtlService } from './etl.service';
import { Roles } from '../auth/roles.decorator';
import { UserRole } from '../auth/auth.types';
import { UploadUrlDto } from './dto/upload-url.dto';
import { RunJobDto } from './dto/run-job.dto';
import {
  EtlCapabilities,
  EtlJobStatus,
  RunJobResponse,
  UploadUrlResponse,
} from './etl.types';

@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Roles(UserRole.ADMIN)
@Controller('api/etl')
export class EtlController {
  constructor(private readonly etl: EtlService) {}

  @Get('capabilities')
  getCapabilities(): EtlCapabilities {
    return this.etl.getCapabilities();
  }

  @Post('upload-url')
  async getUploadUrl(@Body() dto: UploadUrlDto): Promise<UploadUrlResponse> {
    return this.etl.getUploadUrl(dto);
  }

  @Post('run')
  async runJob(@Body() dto: RunJobDto): Promise<RunJobResponse> {
    return this.etl.runJob(dto);
  }

  @Get('status')
  async getJobStatus(@Query('jobId') jobId?: string): Promise<EtlJobStatus> {
    return this.etl.getJobStatus(jobId || undefined);
  }
}
