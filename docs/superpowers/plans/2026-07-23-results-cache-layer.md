# Results Cache Layer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Redis cache-aside layer to `/api/results` and `/api/contests` endpoints so concurrent users share a single DuckDB process and only the first request for each unique query pays the ~10s DuckDB cost.

**Architecture:** A new `ResultsCacheService` sits between `ResultsController` and the existing `ResultsService`. It checks Redis (versioned keys) first, delegates to `ResultsService` (DuckDB) on miss, caches the result with 24h TTL. An in-process `Map<string, Promise>` dedups concurrent identical requests (stampede guard). The seed script bumps a `results:version` pointer after ETL completes — one `INCR` command atomically invalidates all cached keys.

**Tech Stack:** NestJS 11, ioredis 5, jest 30, ts-jest, TypeScript 5

## Global Constraints

- Redis is optional — when `REDIS_URL` is not set or Redis is down, all cache methods return null/false and the system falls through to DuckDB transparently.
- `ResultsService` must remain unchanged — it is the DuckDB fallback.
- The 5 light endpoints (`/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers`) stay on `ResultsService` directly — no caching.
- Cache TTL: 24 hours (86400 seconds) on every cached result key.
- Version pointer: Redis integer key `results:version`, default `1` when missing.
- Existing method names: `ResultsService.queryResults(dto)` and `ResultsService.getContestsByGeography(params)`.
- `RedisModule` is `@Global()` — no explicit import needed in `ResultsModule`.
- Test command: `cd apps/api && pnpm test`
- Typecheck is not configured separately — tests compile via ts-jest.

---

## File Structure

| File | Responsibility |
|---|---|
| `apps/api/src/modules/redis/redis.service.ts` | Add 3 methods: `getCachedResult`, `setCachedResult`, `getResultsVersion` |
| `apps/api/src/modules/results/results-cache.service.ts` | **New** — cache-aside + stampede guard, wraps `ResultsService` |
| `apps/api/src/modules/results/results.controller.ts` | Inject `ResultsCacheService`, route `/results` + `/contests` through it |
| `apps/api/src/modules/results/results.module.ts` | Add `ResultsCacheService` to providers |
| `apps/api/src/modules/results/__tests__/results-cache.service.spec.ts` | **New** — tests for cache hit/miss/stampede/fallback/error |
| `apps/api/src/modules/results/__tests__/results.controller.spec.ts` | Update — mock `ResultsCacheService` for `/results` + `/contests` |
| `apps/api/scripts/seed-redis.ts` | Add `INCR results:version` at end of `main()` |

---

### Task 1: Add results cache methods to RedisService

**Files:**
- Modify: `apps/api/src/modules/redis/redis.service.ts`
- Test: `apps/api/src/modules/results/__tests__/results-cache.service.spec.ts` (created in Task 2 — this task only adds the methods)

**Interfaces:**
- Produces: `RedisService.getCachedResult(key: string): Promise<any | null>`, `RedisService.setCachedResult(key: string, value: any, ttlSeconds: number): Promise<void>`, `RedisService.getResultsVersion(): Promise<number>`

- [ ] **Step 1: Add the three methods to RedisService**

Add these methods to `apps/api/src/modules/redis/redis.service.ts`, immediately before the `onModuleDestroy` method (before line 114):

```typescript
  // --- Results Cache ---

  async getCachedResult(key: string): Promise<any | null> {
    const c = await this.ensureClient();
    if (!c) return null;
    const raw = await c.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      this.logger.warn(`Failed to parse cached result for key "${key}"`);
      return null;
    }
  }

  async setCachedResult(key: string, value: any, ttlSeconds: number): Promise<void> {
    const c = await this.ensureClient();
    if (!c) return;
    await c.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async getResultsVersion(): Promise<number> {
    const c = await this.ensureClient();
    if (!c) return 1;
    const raw = await c.get('results:version');
    if (!raw) return 1;
    return parseInt(raw, 10);
  }
```

- [ ] **Step 2: Verify the file compiles**

Run: `cd apps/api && pnpm test -- --testPathPattern results.controller --listTests 2>&1 | head -5`
Expected: existing test files listed without compile errors (the new methods aren't called yet, but the file must compile).

- [ ] **Step 3: Commit**

```bash
git add apps/api/src/modules/redis/redis.service.ts
git commit -m "feat(redis): add getCachedResult, setCachedResult, getResultsVersion methods"
```

---

### Task 2: Create ResultsCacheService with stampede guard

**Files:**
- Create: `apps/api/src/modules/results/results-cache.service.ts`
- Test: `apps/api/src/modules/results/__tests__/results-cache.service.spec.ts`

**Interfaces:**
- Consumes: `ResultsService.queryResults(dto: ResultQueryDto): ResultsResponse`, `ResultsService.getContestsByGeography(params: ContestQueryParams): ContestInfo[]`, `RedisService.getCachedResult(key): Promise<any|null>`, `RedisService.setCachedResult(key, value, ttl): Promise<void>`, `RedisService.getResultsVersion(): Promise<number>`
- Produces: `ResultsCacheService.getResults(dto: ResultQueryDto): Promise<ResultsResponse>`, `ResultsCacheService.getContests(params: { reg?, prv?, mun?, brgy? }): Promise<ContestInfo[]>`

- [ ] **Step 1: Write the failing tests**

Create `apps/api/src/modules/results/__tests__/results-cache.service.spec.ts`:

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { ResultsCacheService } from '../results-cache.service';
import { ResultsService } from '../results.service';
import { RedisService } from '../../redis/redis.service';

type RedisMock = Pick<
  RedisService,
  'getCachedResult' | 'setCachedResult' | 'getResultsVersion'
>;

function createMockRedis(version: number = 1): jest.Mocked<RedisMock> {
  return {
    getCachedResult: jest.fn().mockResolvedValue(null),
    setCachedResult: jest.fn().mockResolvedValue(undefined),
    getResultsVersion: jest.fn().mockResolvedValue(version),
  } as jest.Mocked<RedisMock>;
}

function createMockResultsService(): jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography'>> {
  return {
    queryResults: jest.fn(),
    getContestsByGeography: jest.fn(),
  } as jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography'>>;
}

async function buildService(
  redis: RedisMock,
  results: Pick<ResultsService, 'queryResults' | 'getContestsByGeography'>,
): Promise<{ module: TestingModule; service: ResultsCacheService }> {
  const module = await Test.createTestingModule({
    providers: [
      ResultsCacheService,
      { provide: ResultsService, useValue: results },
      { provide: RedisService, useValue: redis },
    ],
  }).compile();
  const service = module.get<ResultsCacheService>(ResultsCacheService);
  return { module, service };
}

describe('ResultsCacheService', () => {
  let redis: jest.Mocked<RedisMock>;
  let resultsService: jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography'>>;

  beforeEach(() => {
    redis = createMockRedis();
    resultsService = createMockResultsService();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('should be defined', async () => {
    const { service } = await buildService(redis, resultsService);
    expect(service).toBeDefined();
  });

  describe('getResults', () => {
    it('returns cached value on cache HIT — DuckDB not called', async () => {
      const cached = { level: 'national', filters: {}, contests: [] };
      redis.getCachedResult.mockResolvedValue(cached);

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;
      const result = await service.getResults(dto);

      expect(result).toEqual(cached);
      expect(redis.getCachedResult).toHaveBeenCalledWith('results:cache:v1:results:national:all:all:all:all:all:all:all');
      expect(resultsService.queryResults).not.toHaveBeenCalled();
      expect(redis.setCachedResult).not.toHaveBeenCalled();
    });

    it('runs DuckDB on cache MISS and stores result in Redis', async () => {
      const fresh = { level: 'national', filters: { level: 'national' }, contests: [] };
      resultsService.queryResults.mockReturnValue(fresh);
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;
      const result = await service.getResults(dto);

      expect(result).toEqual(fresh);
      expect(resultsService.queryResults).toHaveBeenCalledWith(dto);
      expect(redis.setCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:results:national:all:all:all:all:all:all:all',
        fresh,
        86400,
      );
    });

    it('builds key with all optional params values', async () => {
      redis.getCachedResult.mockResolvedValue({ cached: true });
      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'region', reg: 'NCR', contest: '00399000', national_only: 'true' } as any;
      await service.getResults(dto);

      expect(redis.getCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:results:region:00399000:NCR:all:all:all:all:true',
      );
    });
  });

  describe('getContests', () => {
    it('returns cached value on cache HIT — DuckDB not called', async () => {
      const cached = [{ code: '00399000', name: 'SENATOR', category: 'Senator' }];
      redis.getCachedResult.mockResolvedValue(cached);

      const { service } = await buildService(redis, resultsService);
      const result = await service.getContests({ reg: 'NCR' });

      expect(result).toEqual(cached);
      expect(redis.getCachedResult).toHaveBeenCalledWith('results:cache:v1:contests:NCR:all:all:all');
      expect(resultsService.getContestsByGeography).not.toHaveBeenCalled();
    });

    it('runs DuckDB on cache MISS and stores result in Redis', async () => {
      const fresh = [{ code: '00399000', name: 'SENATOR', category: 'Senator' }];
      resultsService.getContestsByGeography.mockReturnValue(fresh);
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const result = await service.getContests({ reg: 'NCR' });

      expect(result).toEqual(fresh);
      expect(resultsService.getContestsByGeography).toHaveBeenCalledWith({ reg: 'NCR' });
      expect(redis.setCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:contests:NCR:all:all:all',
        fresh,
        86400,
      );
    });
  });

  describe('stampede guard', () => {
    it('dedups concurrent identical requests — DuckDB called once', async () => {
      const fresh = { level: 'national', filters: {}, contests: [] };
      // Make queryResults slow so concurrent calls overlap
      resultsService.queryResults.mockImplementation(() => {
        return new Promise(resolve => setTimeout(() => resolve(fresh), 50));
      });
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;

      const [r1, r2, r3] = await Promise.all([
        service.getResults(dto),
        service.getResults(dto),
        service.getResults(dto),
      ]);

      expect(r1).toEqual(fresh);
      expect(r2).toEqual(fresh);
      expect(r3).toEqual(fresh);
      expect(resultsService.queryResults).toHaveBeenCalledTimes(1);
      expect(redis.setCachedResult).toHaveBeenCalledTimes(1);
    });
  });

  describe('version in key', () => {
    it('different versions produce different keys', async () => {
      redis = createMockRedis(5);
      redis.getCachedResult.mockResolvedValue({ cached: true });
      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;
      await service.getResults(dto);

      expect(redis.getCachedResult).toHaveBeenCalledWith(
        'results:cache:v5:results:national:all:all:all:all:all:all:all',
      );
    });
  });

  describe('Redis down fallback', () => {
    it('getResultsVersion returns 1, getCachedResult returns null — falls through to DuckDB', async () => {
      const fresh = { level: 'national', filters: {}, contests: [] };
      resultsService.queryResults.mockReturnValue(fresh);
      const downRedis: jest.Mocked<RedisMock> = {
        getResultsVersion: jest.fn().mockResolvedValue(1),
        getCachedResult: jest.fn().mockResolvedValue(null),
        setCachedResult: jest.fn().mockResolvedValue(undefined),
      } as jest.Mocked<RedisMock>;

      const { service } = await buildService(downRedis, resultsService);
      const dto = { level: 'national' } as any;
      const result = await service.getResults(dto);

      expect(result).toEqual(fresh);
      expect(resultsService.queryResults).toHaveBeenCalled();
    });
  });

  describe('DuckDB error propagation', () => {
    it('DuckDB failure rejects, no cache write, in-flight cleared', async () => {
      resultsService.queryResults.mockImplementation(() => {
        throw new Error('DuckDB failed');
      });
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;

      await expect(service.getResults(dto)).rejects.toThrow('DuckDB failed');
      expect(redis.setCachedResult).not.toHaveBeenCalled();

      // In-flight map cleared — next call should try DuckDB again (not hang)
      resultsService.queryResults.mockReturnValue({ level: 'national', filters: {}, contests: [] });
      const result2 = await service.getResults(dto);
      expect(result2.contests).toEqual([]);
    });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/api && pnpm test -- --testPathPattern results-cache.service`
Expected: FAIL with "Cannot find module '../results-cache.service'"

- [ ] **Step 3: Write the minimal implementation**

Create `apps/api/src/modules/results/results-cache.service.ts`:

```typescript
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
  private inflight = new Map<string, Promise<unknown>>();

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
      await this.redis.setCachedResult(key, result, 86400);
      return result;
    })();

    this.inflight.set(key, promise);
    promise.finally(() => this.inflight.delete(key));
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
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/api && pnpm test -- --testPathPattern results-cache.service`
Expected: PASS — all 9 tests pass

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/results/results-cache.service.ts apps/api/src/modules/results/__tests__/results-cache.service.spec.ts
git commit -m "feat(results): add ResultsCacheService with cache-aside + stampede guard"
```

---

### Task 3: Wire ResultsCacheService into ResultsModule and ResultsController

**Files:**
- Modify: `apps/api/src/modules/results/results.module.ts`
- Modify: `apps/api/src/modules/results/results.controller.ts`
- Modify: `apps/api/src/modules/results/__tests__/results.controller.spec.ts`

**Interfaces:**
- Consumes: `ResultsCacheService.getResults(dto): Promise<ResultsResponse>`, `ResultsCacheService.getContests(params): Promise<ContestInfo[]>`

- [ ] **Step 1: Update the controller spec to mock ResultsCacheService**

Replace the entire contents of `apps/api/src/modules/results/__tests__/results.controller.spec.ts` with:

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { ResultsController } from '../results.controller';
import { ResultsService } from '../results.service';
import { ResultsCacheService } from '../results-cache.service';

describe('ResultsController', () => {
  let controller: ResultsController;

  const mockResultsService = {
    getDistinctValues: jest.fn(),
  };

  const mockCacheService = {
    getResults: jest.fn(),
    getContests: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ResultsController],
      providers: [
        { provide: ResultsService, useValue: mockResultsService },
        { provide: ResultsCacheService, useValue: mockCacheService },
      ],
    }).compile();

    controller = module.get<ResultsController>(ResultsController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('GET /api/results should call cacheService.getResults', async () => {
    const dto = { level: 'national' };
    const cached = { level: 'national', filters: {}, contests: [] };
    mockCacheService.getResults.mockResolvedValue(cached);
    const result = await controller.getResults(dto as any);
    expect(mockCacheService.getResults).toHaveBeenCalledWith(dto);
    expect(result).toEqual(cached);
  });

  it('GET /api/regions should call resultsService.getDistinctValues', () => {
    mockResultsService.getDistinctValues.mockReturnValue(['NCR', 'CAR']);
    const result = controller.getRegions();
    expect(result).toEqual(['NCR', 'CAR']);
    expect(mockResultsService.getDistinctValues).toHaveBeenCalledWith('region', 'reg_name');
  });

  it('GET /api/regions/:reg/provinces should call getDistinctValues', () => {
    mockResultsService.getDistinctValues.mockReturnValue(['MANILA']);
    const result = controller.getProvinces('NCR');
    expect(result).toEqual(['MANILA']);
    expect(mockResultsService.getDistinctValues).toHaveBeenCalledWith('province', 'prv_name', { reg_name: 'NCR' });
  });

  it('GET /api/contests should call cacheService.getContests with query params', async () => {
    const cached = [{ code: '00399000', name: 'SENATOR', category: 'Senator' }];
    mockCacheService.getContests.mockResolvedValue(cached);
    const result = await controller.getContests('NCR', 'METRO MANILA', undefined, undefined);
    expect(mockCacheService.getContests).toHaveBeenCalledWith({
      reg: 'NCR',
      prv: 'METRO MANILA',
    });
    expect(result).toEqual(cached);
  });

  it('GET /api/contests should work with no params', async () => {
    mockCacheService.getContests.mockResolvedValue([]);
    const result = await controller.getContests();
    expect(mockCacheService.getContests).toHaveBeenCalledWith({});
  });
});
```

- [ ] **Step 2: Run controller tests to verify they fail**

Run: `cd apps/api && pnpm test -- --testPathPattern results.controller`
Expected: FAIL — controller still injects `ResultsService` only, `getResults`/`getContests` on cache service not wired

- [ ] **Step 3: Add ResultsCacheService to ResultsModule providers**

Replace the entire contents of `apps/api/src/modules/results/results.module.ts` with:

```typescript
import { Module } from '@nestjs/common';
import { ResultsController } from './results.controller';
import { ResultsService } from './results.service';
import { ResultsCacheService } from './results-cache.service';

@Module({
  controllers: [ResultsController],
  providers: [ResultsService, ResultsCacheService],
})
export class ResultsModule {}
```

- [ ] **Step 4: Update ResultsController to route /results and /contests through cache**

Replace the entire contents of `apps/api/src/modules/results/results.controller.ts` with:

```typescript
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
```

Note: The controller's `getContests` now explicitly builds the params object so that the cache key is deterministic regardless of which optional params are passed (undefined values are excluded).

- [ ] **Step 5: Run controller tests to verify they pass**

Run: `cd apps/api && pnpm test -- --testPathPattern results.controller`
Expected: PASS — all 6 tests pass

- [ ] **Step 6: Run the full results test suite to verify nothing broke**

Run: `cd apps/api && pnpm test -- --testPathPattern results`
Expected: PASS — results-cache.service.spec.ts (9 tests) + results.controller.spec.ts (6 tests) + results.service.spec.ts (existing) all pass

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/modules/results/results.module.ts apps/api/src/modules/results/results.controller.ts apps/api/src/modules/results/__tests__/results.controller.spec.ts
git commit -m "feat(results): wire ResultsCacheService into controller and module"
```

---

### Task 4: Bump results:version in seed-redis.ts

**Files:**
- Modify: `apps/api/scripts/seed-redis.ts:346-357`

**Interfaces:**
- Consumes: existing `redis` instance in `main()`
- Produces: `results:version` Redis key incremented after each seed run

- [ ] **Step 1: Add the version bump to the seed script**

In `apps/api/scripts/seed-redis.ts`, find the `main()` function. The current end of the try block (around line 354-356) is:

```typescript
    const dbsize = await redis.dbsize();
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\nDone in ${elapsed}s! Redis DB has ${dbsize} keys.`);
```

Replace it with:

```typescript
    const dbsize = await redis.dbsize();
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\nDone in ${elapsed}s! Redis DB has ${dbsize} keys.`);

    // Bump results cache version — invalidates all results cache keys atomically
    const newVersion = await redis.incr('results:version');
    console.log(`Results cache version bumped to ${newVersion}`);
```

- [ ] **Step 2: Verify the file compiles**

Run: `cd apps/api && npx tsc --noEmit scripts/seed-redis.ts 2>&1 | head -5`
Expected: no errors (if tsc isn't configured for scripts, this may warn — acceptable. The script is run via ts-node which compiles on the fly.)

- [ ] **Step 3: Commit**

```bash
git add apps/api/scripts/seed-redis.ts
git commit -m "feat(seed): bump results:version after seeding to invalidate results cache"
```

---

### Task 5: Run full test suite and verify integration

**Files:**
- No file changes — verification only

- [ ] **Step 1: Run the full test suite**

Run: `cd apps/api && pnpm test`
Expected: all tests pass (74 existing + 9 new cache tests = 83 total). If the count differs, check the Jest output for which tests were collected.

- [ ] **Step 2: Manual smoke test with running API**

This step requires a running API, Redis, and Parquet data. If unavailable, skip and note it.

Start the API:
```bash
cd apps/api && REDIS_URL=redis://localhost:6379 npm run dev
```

In another terminal, verify version pointer exists (or defaults):
```bash
redis-cli GET results:version
# → null (first run) or a number
```

Hit the results endpoint and observe cache miss → DuckDB → cache write in API logs:
```bash
curl -s -o /dev/null -w "%{time_total}s\n" "http://localhost:3001/api/results?level=national"
# First call: ~10s (DuckDB). Logs show: "Cache MISS: ... — querying DuckDB"
```

Hit again — should be instant:
```bash
curl -s -o /dev/null -w "%{time_total}s\n" "http://localhost:3001/api/results?level=national"
# Second call: <0.05s. Logs show: "Cache HIT: ..."
```

Verify the cache key in Redis:
```bash
redis-cli KEYS "results:cache:*" | head -5
# → results:cache:v1:results:national:all:all:all:all:all:all:all
```

- [ ] **Step 3: Commit any remaining work (if smoke test surfaced fixes)**

If the smoke test surfaces issues, fix and commit them. If everything passes, no commit needed.