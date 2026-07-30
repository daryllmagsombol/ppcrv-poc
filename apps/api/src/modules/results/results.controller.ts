import { Controller, Get, Param, Query, UsePipes, ValidationPipe, BadRequestException } from '@nestjs/common';
import { ResultsService } from './results.service';
import { ResultsCacheService } from './results-cache.service';
import { ResultQueryDto } from './dto/result-query.dto';
import { ResultsResponse } from './dto/results-response.dto';
import { ContestInfo } from './dto/contest-info.dto';
import { Public } from '../auth/public.decorator';

@Public()
@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }))
@Controller('api')
export class ResultsController {
  constructor(
    private readonly resultsService: ResultsService,
    private readonly resultsCache: ResultsCacheService,
  ) {}

  @Get('results')
  async getResults(@Query() query: ResultQueryDto): Promise<ResultsResponse> {
    return this.resultsCache.getResults(query);
  }

  @Get('regions')
  getRegions(): string[] {
    return this.resultsService.getDistinctValues('region', 'reg_name');
  }

  @Get('regions/:reg/provinces')
  getProvinces(@Param('reg') reg: string): string[] {
    return this.resultsService.getDistinctValues('province', 'prv_name', { reg_name: reg });
  }

  @Get('regions/:reg/provinces/:prv/municipalities')
  getMunicipalities(@Param('reg') reg: string, @Param('prv') prv: string): string[] {
    return this.resultsService.getDistinctValues('municipality', 'mun_name', {
      reg_name: reg,
      prv_name: prv,
    });
  }

  @Get('regions/:reg/provinces/:prv/municipalities/:mun/barangays')
  getBarangays(
    @Param('reg') reg: string,
    @Param('prv') prv: string,
    @Param('mun') mun: string,
  ): string[] {
    return this.resultsService.getDistinctValues('barangay', 'brgy_name', {
      reg_name: reg,
      prv_name: prv,
      mun_name: mun,
    });
  }

  @Get('barangays/:brgy/voting-centers')
  getVotingCenters(
    @Param('brgy') brgy: string,
    @Query('reg') reg?: string,
    @Query('prv') prv?: string,
    @Query('mun') mun?: string,
  ): string[] {
    if (!reg || !prv || !mun) {
      throw new BadRequestException('voting-centers requires reg, prv, and mun query params');
    }
    const parents: Record<string, string> = { brgy_name: brgy, reg_name: reg, prv_name: prv, mun_name: mun };
    return this.resultsService.getDistinctValues('precinct', 'pollplace', parents);
  }

  @Get('contests')
  async getContests(
    @Query('reg') reg?: string,
    @Query('prv') prv?: string,
    @Query('mun') mun?: string,
    @Query('brgy') brgy?: string,
  ): Promise<ContestInfo[]> {
    const params: { reg?: string; prv?: string; mun?: string; brgy?: string } = {};
    if (reg) params.reg = reg;
    if (prv) params.prv = prv;
    if (mun) params.mun = mun;
    if (brgy) params.brgy = brgy;
    return this.resultsCache.getContests(params);
  }
}