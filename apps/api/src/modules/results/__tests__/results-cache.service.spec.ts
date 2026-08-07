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

function createMockResultsService(): jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography' | 'getDistinctValues'>> {
  return {
    queryResults: jest.fn(),
    getContestsByGeography: jest.fn(),
    getDistinctValues: jest.fn(),
  } as jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography' | 'getDistinctValues'>>;
}

async function buildService(
  redis: RedisMock,
  results: Pick<ResultsService, 'queryResults' | 'getContestsByGeography' | 'getDistinctValues'>,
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
  let resultsService: jest.Mocked<Pick<ResultsService, 'queryResults' | 'getContestsByGeography' | 'getDistinctValues'>>;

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
      resultsService.queryResults.mockResolvedValue(fresh);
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
      resultsService.getContestsByGeography.mockResolvedValue(fresh);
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
      resultsService.queryResults.mockImplementation((() => {
        return new Promise(resolve => setTimeout(() => resolve(fresh), 50));
      }) as any);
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
      resultsService.queryResults.mockResolvedValue(fresh);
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

  describe('cache write failure', () => {
    it('returns DuckDB result even when setCachedResult rejects', async () => {
      const fresh = { level: 'national', filters: {}, contests: [] };
      resultsService.queryResults.mockResolvedValue(fresh);
      redis.getCachedResult.mockResolvedValue(null);
      redis.setCachedResult.mockRejectedValue(new Error('Redis write failed'));

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;
      const result = await service.getResults(dto);

      expect(result).toEqual(fresh);
      expect(resultsService.queryResults).toHaveBeenCalled();
      expect(redis.setCachedResult).toHaveBeenCalled();
    });
  });

  describe('DuckDB error propagation', () => {
    it('DuckDB failure rejects, no cache write, in-flight cleared', async () => {
      resultsService.queryResults.mockRejectedValue(new Error('DuckDB failed'));
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const dto = { level: 'national' } as any;

      await expect(service.getResults(dto)).rejects.toThrow('DuckDB failed');
      expect(redis.setCachedResult).not.toHaveBeenCalled();

      // In-flight map cleared — next call should try DuckDB again (not hang)
      resultsService.queryResults.mockResolvedValue({ level: 'national', filters: {}, contests: [] });
      const result2 = await service.getResults(dto);
      expect(result2.contests).toEqual([]);
    });
  });

  describe('getGeoDistinct', () => {
    it('returns cached value on cache HIT — DuckDB not called', async () => {
      const cached = ['NCR', 'CAR', 'BARMM'];
      redis.getCachedResult.mockResolvedValue(cached);

      const { service } = await buildService(redis, resultsService);
      const result = await service.getGeoDistinct('region', 'reg_name');

      expect(result).toEqual(cached);
      expect(redis.getCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:geo:region:all:all:all:all',
      );
      expect(resultsService.getDistinctValues).not.toHaveBeenCalled();
    });

    it('runs DuckDB on cache MISS and stores result in Redis', async () => {
      const fresh = ['MANILA', 'QUEZON CITY'];
      resultsService.getDistinctValues.mockResolvedValue(fresh);
      redis.getCachedResult.mockResolvedValue(null);

      const { service } = await buildService(redis, resultsService);
      const result = await service.getGeoDistinct('province', 'prv_name', { reg_name: 'NCR' });

      expect(result).toEqual(fresh);
      expect(resultsService.getDistinctValues).toHaveBeenCalledWith('province', 'prv_name', { reg_name: 'NCR' });
      expect(redis.setCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:geo:province:NCR:all:all:all',
        fresh,
        86400,
      );
    });

    it('different parents produce different keys', async () => {
      redis.getCachedResult.mockResolvedValue(['BARIRA']);

      const { service } = await buildService(redis, resultsService);
      await service.getGeoDistinct('barangay', 'brgy_name', {
        reg_name: 'BARMM',
        prv_name: 'MAGUINDANAO DEL NORTE',
        mun_name: 'BARIRA',
      });

      expect(redis.getCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:geo:barangay:BARMM:MAGUINDANAO DEL NORTE:BARIRA:all',
      );
    });

    it('no parents produces all all markers', async () => {
      redis.getCachedResult.mockResolvedValue(['BARMM', 'NCR']);

      const { service } = await buildService(redis, resultsService);
      await service.getGeoDistinct('region', 'reg_name');

      expect(redis.getCachedResult).toHaveBeenCalledWith(
        'results:cache:v1:geo:region:all:all:all:all',
      );
    });
  });
});