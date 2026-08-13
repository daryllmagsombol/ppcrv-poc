import { Injectable, Logger } from '@nestjs/common';
import { ResultsService } from './results.service';
import { RedisService } from '../redis/redis.service';
import { ResultQueryDto } from './dto/result-query.dto';
import { ResultsResponse } from './dto/results-response.dto';
import { ContestInfo } from './dto/contest-info.dto';

interface ContestParams {
  reg?: string;
  prv?: string;
  mun?: string;
  brgy?: string;
}

@Injectable()
export class ResultsCacheService {
  private readonly logger = new Logger(ResultsCacheService.name);
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly results: ResultsService,
    private readonly redis: RedisService,
  ) {}

  async getResults(dto: ResultQueryDto): Promise<ResultsResponse> {
    const version = await this.redis.getResultsVersion();
    const key = this.buildResultsKey(version, dto);
    return this.getOrCompute(key, () => this.results.queryResults(dto));
  }

  async getContests(params: ContestParams): Promise<ContestInfo[]> {
    const version = await this.redis.getResultsVersion();
    const key = this.buildContestsKey(version, params);
    return this.getOrCompute(key, () => this.results.getContestsByGeography(params));
  }

  async getGeoDistinct(
    level: string,
    column: string,
    parents?: Record<string, string>,
  ): Promise<string[]> {
    const version = await this.redis.getResultsVersion();
    const key = this.buildGeoKey(version, level, parents);
    return this.getOrCompute(key, () =>
      this.results.getDistinctValues(level, column, parents),
    );
  }

  private async getOrCompute<T>(key: string, compute: () => T | Promise<T>): Promise<T> {
    if (this.inflight.has(key)) {
      this.logger.log(`Stampede guard: dedup in-flight request for ${key}`);
      return this.inflight.get(key)! as Promise<T>;
    }

    const promise = (async () => {
      const cached = await this.redis.getCachedResult(key);
      if (cached) {
        this.logger.log(`Cache HIT: ${key}`);
        return cached as T;
      }

      this.logger.log(`Cache MISS: ${key} — querying DuckDB`);
      const result = await compute();
      try {
        await this.redis.setCachedResult(key, result, 86400);
      } catch (err) {
        this.logger.warn(`Cache write failed for ${key}: ${(err as Error).message}`);
      }
      return result;
    })();

    this.inflight.set(key, promise);
    promise.then(
      () => this.inflight.delete(key),
      () => this.inflight.delete(key),
    );
    return promise;
  }

  private buildResultsKey(version: number, dto: ResultQueryDto): string {
    const parts = [
      dto.level || 'all',
      dto.contest || 'all',
      dto.reg || 'all',
      dto.prv || 'all',
      dto.mun || 'all',
      dto.brgy || 'all',
      dto.vc || 'all',
      dto.national_only || 'all',
    ];
    return `results:cache:v${version}:results:${parts.join(':')}`;
  }

  private buildContestsKey(version: number, params: ContestParams): string {
    const parts = [
      params.reg || 'all',
      params.prv || 'all',
      params.mun || 'all',
      params.brgy || 'all',
    ];
    return `results:cache:v${version}:contests:${parts.join(':')}`;
  }

  private buildGeoKey(
    version: number,
    level: string,
    parents?: Record<string, string>,
  ): string {
    const p = parents ?? {};
    const parts = [
      level,
      p.reg_name || 'all',
      p.prv_name || 'all',
      p.mun_name || 'all',
      p.brgy_name || 'all',
    ];
    return `results:cache:v${version}:geo:${parts.join(':')}`;
  }
}