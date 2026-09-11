import { Test, TestingModule } from '@nestjs/testing';
import { AnalyticsService } from '../analytics.service';
import { RedisService } from '../../redis/redis.service';
import { Pool } from 'pg';

const execFileSyncMock = jest.fn();

jest.mock('child_process', () => ({
  execFileSync: (...args: any[]) => execFileSyncMock(...args),
}));

jest.mock('pg', () => {
  const mockQuery = jest.fn();
  return {
    Pool: jest.fn().mockImplementation(() => ({
      query: mockQuery,
      end: jest.fn(),
    })),
    __mockQuery: mockQuery,
  };
});

type RedisMock = Pick<
  RedisService,
  'isAvailable' | 'hgetallGeoStatus' | 'getVoteShare'
>;

function createMockRedis(available: boolean): jest.Mocked<RedisMock> {
  return {
    isAvailable: jest.fn().mockResolvedValue(available),
    hgetallGeoStatus: jest.fn().mockResolvedValue({}),
    getVoteShare: jest.fn().mockResolvedValue(null),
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

    // Key format must match the seeder: analytics:votes:{contest}:{level}[:{geo}]
    it('getVoteShare builds region key without doubling the level', async () => {
      (availableRedis.getVoteShare as jest.Mock).mockResolvedValue(null);
      const { service: svc } = await buildServiceWith(availableRedis);
      await svc.getVoteShare({ contest: '01836007', reg: 'BARMM' });
      expect(availableRedis.getVoteShare).toHaveBeenCalledWith('analytics:votes:01836007:reg:BARMM');
    });

    it('getVoteShare builds province key', async () => {
      (availableRedis.getVoteShare as jest.Mock).mockResolvedValue(null);
      const { service: svc } = await buildServiceWith(availableRedis);
      await svc.getVoteShare({ contest: '01836007', reg: 'BARMM', prv: 'LANAO DEL SUR' });
      expect(availableRedis.getVoteShare).toHaveBeenCalledWith('analytics:votes:01836007:prv:LANAO DEL SUR');
    });

    it('getVoteShare builds municipality key', async () => {
      (availableRedis.getVoteShare as jest.Mock).mockResolvedValue(null);
      const { service: svc } = await buildServiceWith(availableRedis);
      await svc.getVoteShare({ contest: '01836007', reg: 'BARMM', prv: 'LANAO DEL SUR', mun: 'MARAWI CITY' });
      expect(availableRedis.getVoteShare).toHaveBeenCalledWith('analytics:votes:01836007:mun:MARAWI CITY');
    });
  });

  describe('with Redis unavailable (hybrid PG+DuckDB fallback)', () => {
    let mockQuery: jest.Mock;

    beforeEach(() => {
      const pg = require('pg');
      mockQuery = pg.__mockQuery;
      mockQuery.mockReset();
      execFileSyncMock.mockReset();
    });

    it('getGeographyStatus queries PG for totals and DuckDB for reported', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'NCR', total_precincts: '100' }],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'NCR', reported_precincts: '80', reported_votes: '400' }]),
      );

      const result = await service.getGeographyStatus();

      expect(result).toEqual([
        { name: 'NCR', totalPrecincts: 100, reportedPrecincts: 80, completionRate: 80 },
      ]);
      expect(mockQuery).toHaveBeenCalled();
      expect(execFileSyncMock).toHaveBeenCalled();
    });

    it('getGeographyStatus handles empty results', async () => {
      mockQuery.mockResolvedValue({ rows: [] });
      execFileSyncMock.mockReturnValue(JSON.stringify([]));

      const result = await service.getGeographyStatus();

      expect(result).toEqual([]);
    });

    it('getGeographyStatus returns reported=0 when DuckDB has no data for a region', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'NCR', total_precincts: '100' }],
      });
      execFileSyncMock.mockReturnValue(JSON.stringify([]));

      const result = await service.getGeographyStatus();

      expect(result).toEqual([
        { name: 'NCR', totalPrecincts: 100, reportedPrecincts: 0, completionRate: 0 },
      ]);
    });

    it('getGeographyStatus excludes PG regions not present in DuckDB results', async () => {
      mockQuery.mockResolvedValue({
        rows: [
          { name: 'NCR', total_precincts: '100' },
          { name: 'BARMM', total_precincts: '200' },
        ],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'NCR', reported_precincts: '80', reported_votes: '400' }]),
      );

      const result = await service.getGeographyStatus();

      expect(result).toHaveLength(2);
      expect(result.find(r => r.name === 'NCR')?.reportedPrecincts).toBe(80);
      expect(result.find(r => r.name === 'BARMM')?.reportedPrecincts).toBe(0);
    });

    // Zero-vote guard: placeholder builds produce Parquet rows for every
    // precinct with votes=0. Transmission must show 0%, not 100%.
    it('getGeographyStatus reports zero precincts when Parquet rows carry zero votes', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'BARMM', total_precincts: '5212' }],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'BARMM', reported_precincts: '5212', reported_votes: '0' }]),
      );

      const result = await service.getGeographyStatus();

      expect(result).toEqual([
        { name: 'BARMM', totalPrecincts: 5212, reportedPrecincts: 0, completionRate: 0 },
      ]);
    });

    it('getGeographyStatus reports 0 only for zero-vote nodes, keeps reported nodes', async () => {
      mockQuery.mockResolvedValue({
        rows: [
          { name: 'NCR', total_precincts: '100' },
          { name: 'BARMM', total_precincts: '200' },
        ],
      });
      execFileSyncMock.mockReturnValue(JSON.stringify([
        { name: 'NCR', reported_precincts: '80', reported_votes: '999' },
        { name: 'BARMM', reported_precincts: '200', reported_votes: '0' },
      ]));

      const result = await service.getGeographyStatus();

      expect(result.find(r => r.name === 'NCR')?.completionRate).toBe(80);
      expect(result.find(r => r.name === 'BARMM')?.completionRate).toBe(0);
    });

    // Guards the 2-decimal rounding: 533/534 = 99.81% must NOT round to 100.
    it('getGeographyStatus keeps 2 decimals for non-whole ratios', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'BASILAN', total_precincts: '534' }],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'BASILAN', reported_precincts: '533', reported_votes: '42' }]),
      );

      const result = await service.getGeographyStatus();

      expect(result[0].completionRate).toBe(99.81);
    });

    it('getGeographyStatus handles PG error gracefully', async () => {
      mockQuery.mockRejectedValue(new Error('PG unavailable'));
      execFileSyncMock.mockReturnValue(JSON.stringify([{ name: 'NCR', reported_precincts: '80', reported_votes: '400' }]));

      const result = await service.getGeographyStatus();

      expect(result).toEqual([]);
    });

    it('getProvinceStatus queries with region filter', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'METRO MANILA', total_precincts: '50' }],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'METRO MANILA', reported_precincts: '40', reported_votes: '200' }]),
      );

      const result = await service.getProvinceStatus('NCR');

      expect(result[0].name).toBe('METRO MANILA');
      expect(result[0].totalPrecincts).toBe(50);
      expect(result[0].reportedPrecincts).toBe(40);
    });

    it('getCityStatus queries with region + province filter', async () => {
      mockQuery.mockResolvedValue({
        rows: [{ name: 'MANILA', total_precincts: '20' }],
      });
      execFileSyncMock.mockReturnValue(
        JSON.stringify([{ name: 'MANILA', reported_precincts: '15', reported_votes: '75' }]),
      );

      const result = await service.getCityStatus('NCR', 'METRO MANILA');

      expect(result[0].name).toBe('MANILA');
      expect(result[0].totalPrecincts).toBe(20);
      expect(result[0].reportedPrecincts).toBe(15);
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

    it('getVoteShare uses geo filters for region/province/municipality', async () => {
      execFileSyncMock.mockReturnValue(JSON.stringify([]));
      await service.getVoteShare({ reg: 'NCR', prv: 'METRO MANILA', mun: 'MANILA' });

      const sql = execFileSyncMock.mock.calls[0][1][2] as string;
      expect(sql).toContain('municipality');
    });
  });
});
