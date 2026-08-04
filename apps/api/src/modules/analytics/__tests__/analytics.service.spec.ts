import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsService } from '../analytics.service';
import { RedisService } from '../../redis/redis.service';

const execFileSyncMock = jest.fn();

jest.mock('child_process', () => ({
  execFileSync: (...args: any[]) => execFileSyncMock(...args),
}));

type RedisMock = Pick<
  RedisService,
  'isAvailable' | 'hgetallGeoStatus' | 'getVoteShare' | 'getUndervotes'
>;

function createMockRedis(available: boolean): jest.Mocked<RedisMock> {
  return {
    isAvailable: jest.fn().mockResolvedValue(available),
    hgetallGeoStatus: jest.fn().mockResolvedValue({}),
    getVoteShare: jest.fn().mockResolvedValue(null),
    getUndervotes: jest.fn().mockResolvedValue(null),
  } as jest.Mocked<RedisMock>;
}

async function buildServiceWith(redis: RedisMock): Promise<{ module: TestingModule; service: AnalyticsService }> {
  const module = await Test.createTestingModule({
    providers: [
      AnalyticsService,
      { provide: RedisService, useValue: redis },
    ],
  }).compile();
  await module.init();
  const service = module.get<AnalyticsService>(AnalyticsService);
  return { module, service };
}

describe('AnalyticsService', () => {
  let service: AnalyticsService;
  let redisService: jest.Mocked<RedisMock>;

  beforeEach(async () => {
    jest.clearAllMocks();
    execFileSyncMock.mockReturnValue('[]');
    redisService = createMockRedis(false);
    process.env.PARQUET_BASE_PATH = '/fake/parquet/path';
    const ctx = await buildServiceWith(redisService);
    service = ctx.service;
  });

  afterEach(() => {
    delete process.env.PARQUET_BASE_PATH;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('with Redis available', () => {
    let availableRedis: jest.Mocked<RedisMock>;

    beforeEach(() => {
      availableRedis = createMockRedis(true);
    });

    it('getGeographyStatus returns mapped regions from Redis hash', async () => {
      (availableRedis.hgetallGeoStatus as jest.Mock).mockResolvedValue({
        NCR: { name: 'NCR', totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 },
        'REGION I': { name: 'REGION I', totalPrecincts: 50, reportedPrecincts: 25, completionRate: 50 },
      });

      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getGeographyStatus();

      expect(result).toEqual([
        { name: 'NCR', totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 },
        { name: 'REGION I', totalPrecincts: 50, reportedPrecincts: 25, completionRate: 50 },
      ]);
      expect(availableRedis.hgetallGeoStatus).toHaveBeenCalledWith('analytics:geo:regions');
    });

    it('getGeographyStatus returns empty array when Redis has no data', async () => {
      (availableRedis.hgetallGeoStatus as jest.Mock).mockResolvedValue({});
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getGeographyStatus();
      expect(result).toEqual([]);
    });

    it('getProvinceStatus returns provinces for a region', async () => {
      (availableRedis.hgetallGeoStatus as jest.Mock).mockResolvedValue({
        MANILA: { name: 'MANILA', totalPrecincts: 10, reportedPrecincts: 8, completionRate: 80 },
      });
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getProvinceStatus('NCR');
      expect(result).toEqual([
        { name: 'MANILA', totalPrecincts: 10, reportedPrecincts: 8, completionRate: 80 },
      ]);
      expect(availableRedis.hgetallGeoStatus).toHaveBeenCalledWith('analytics:geo:province:NCR');
    });

    it('getCityStatus returns cities for a region+province', async () => {
      (availableRedis.hgetallGeoStatus as jest.Mock).mockResolvedValue({
        'CITY A': { name: 'CITY A', totalPrecincts: 5, reportedPrecincts: 4, completionRate: 80 },
      });
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getCityStatus('NCR', 'MANILA');
      expect(result).toEqual([
        { name: 'CITY A', totalPrecincts: 5, reportedPrecincts: 4, completionRate: 80 },
      ]);
      expect(availableRedis.hgetallGeoStatus).toHaveBeenCalledWith('analytics:geo:city:NCR:MANILA');
    });

    it('getVoteShare returns data from Redis', async () => {
      const vsData = {
        contest: '00399000',
        contestName: 'SENATOR OF PHILIPPINES',
        totalVotes: 1000,
        candidates: [{ name: 'CANDIDATE A', party: 'IND', votes: 600, percentage: 60 }],
      };
      (availableRedis.getVoteShare as jest.Mock).mockResolvedValue(vsData);
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getVoteShare({ contest: '00399000' });
      expect(result).toEqual(vsData);
      expect(availableRedis.getVoteShare).toHaveBeenCalledWith('analytics:votes:00399000:nat');
    });

    it('getVoteShare returns empty when key missing', async () => {
      (availableRedis.getVoteShare as jest.Mock).mockResolvedValue(null);
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getVoteShare({ contest: '00399000' });
      expect(result).toEqual({ contest: '00399000', contestName: '', totalVotes: 0, candidates: [] });
    });

    it('getUndervotes returns data from Redis', async () => {
      const uvData = { totalVotes: 1000, totalUndervotes: 50, totalOvervotes: 10, undervoteRate: 5, overvoteRate: 1 };
      (availableRedis.getUndervotes as jest.Mock).mockResolvedValue(uvData);
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getUndervotes({ contest: '00399000' });
      expect(result).toEqual(uvData);
      expect(availableRedis.getUndervotes).toHaveBeenCalledWith('analytics:undervotes:00399000:nat');
    });

    it('getUndervotes returns zeros when key missing', async () => {
      (availableRedis.getUndervotes as jest.Mock).mockResolvedValue(null);
      const { service: svc } = await buildServiceWith(availableRedis);
      const result = await svc.getUndervotes({ contest: '00399000' });
      expect(result).toEqual({ totalVotes: 0, totalUndervotes: 0, totalOvervotes: 0, undervoteRate: 0, overvoteRate: 0 });
    });
  });

  describe('with Redis unavailable (DuckDB fallback)', () => {
    it('getGeographyStatus queries DuckDB and returns mapped results', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ reg_name: 'NCR', total_precincts: '100', reported_precincts: '80' }]),
      );

      const result = await service.getGeographyStatus();

      expect(result).toEqual([
        { name: 'NCR', totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 },
      ]);
      expect(execFileSyncMock).toHaveBeenCalled();
    });

    it('getGeographyStatus handles empty DuckDB result', async () => {
      execFileSyncMock.mockReturnValue(JSON.stringify([]));

      const result = await service.getGeographyStatus();

      expect(result).toEqual([]);
    });

    it('getGeographyStatus handles DuckDB error', async () => {
      execFileSyncMock.mockImplementation(() => {
        throw new Error('DuckDB unavailable');
      });

      const result = await service.getGeographyStatus();

      expect(result).toEqual([]);
    });

    it('getProvinceStatus queries DuckDB with region filter', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ prv_name: 'METRO MANILA', total_precincts: '50', reported_precincts: '40' }]),
      );

      const result = await service.getProvinceStatus('NCR');

      expect(result[0].name).toBe('METRO MANILA');
      expect(result[0].totalPrecincts).toBe(50);
      expect(result[0].reportedPrecincts).toBe(40);
    });

    it('getCityStatus queries DuckDB with region + province filter', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ mun_name: 'MANILA', total_precincts: '20', reported_precincts: '15' }]),
      );

      const result = await service.getCityStatus('NCR', 'METRO MANILA');

      expect(result[0].name).toBe('MANILA');
      expect(result[0].totalPrecincts).toBe(20);
    });

    it('getVoteShare queries DuckDB with contest filter', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ candidate_name: 'CANDIDATE A', party_code: 'IND', votes: '500' }]),
      );

      const result = await service.getVoteShare({ contest: '00399000' });

      expect(result.contest).toBe('00399000');
      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0].name).toBe('CANDIDATE A');
      expect(result.candidates[0].votes).toBe(500);
      expect(result.totalVotes).toBe(500);
    });

    it('getVoteShare handles empty DuckDB results', async () => {
      execFileSyncMock.mockReturnValue(JSON.stringify([]));

      const result = await service.getVoteShare({ contest: '00399000' });

      expect(result.candidates).toEqual([]);
      expect(result.totalVotes).toBe(0);
    });

    it('getVoteShare returns zero percentage when totalVotes is 0', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ candidate_name: 'CANDIDATE A', party_code: 'IND', votes: '0' }]),
      );

      const result = await service.getVoteShare({ contest: '00399000' });

      expect(result.candidates[0].percentage).toBe(0);
    });

    it('getVoteShare handles DuckDB error gracefully', async () => {
      execFileSyncMock.mockImplementation(() => {
        throw new Error('DuckDB unavailable');
      });

      const result = await service.getVoteShare({ contest: '00399000' });

      expect(result.contest).toBe('00399000');
      expect(result.candidates).toEqual([]);
      expect(result.totalVotes).toBe(0);
    });

    it('getUndervotes queries DuckDB and returns parsed data', async () => {
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ total_votes: '1000', total_under_votes: '50', total_over_votes: '10' }]),
      );

      const result = await service.getUndervotes({ contest: '00399000' });

      expect(result.totalVotes).toBe(1000);
      expect(result.totalUndervotes).toBe(50);
      expect(result.totalOvervotes).toBe(10);
      expect(result.undervoteRate).toBe(5);
      expect(result.overvoteRate).toBe(1);
    });

    it('getUndervotes handles empty DuckDB results', async () => {
      execFileSyncMock.mockReturnValue(JSON.stringify([]));

      const result = await service.getUndervotes({ contest: '00399000' });

      expect(result.totalVotes).toBe(0);
      expect(result.totalUndervotes).toBe(0);
    });

    it('getUndervotes handles DuckDB error gracefully', async () => {
      execFileSyncMock.mockImplementation(() => {
        throw new Error('DuckDB unavailable');
      });

      const result = await service.getUndervotes({ contest: '00399000' });

      expect(result.totalVotes).toBe(0);
      expect(result.totalUndervotes).toBe(0);
    });

    it('getVoteShare uses geo filters for region/province/municipality', async () => {
      execFileSyncMock.mockReturnValue(JSON.stringify([]));
      await service.getVoteShare({ reg: 'NCR', prv: 'METRO MANILA', mun: 'MANILA' });

      const sql = execFileSyncMock.mock.calls[0][1][2] as string;
      expect(sql).toContain('municipality');
    });
  });
});
