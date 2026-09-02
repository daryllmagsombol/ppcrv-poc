import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { ResultsService } from '../results.service';

describe('ResultsService', () => {
  let service: ResultsService;

  beforeEach(async () => {
    process.env.PARQUET_BASE_PATH = './apps/etl/output';

    const module: TestingModule = await Test.createTestingModule({
      providers: [ResultsService],
    }).compile();

    service = module.get<ResultsService>(ResultsService);
  });

  afterEach(() => {
    delete process.env.PARQUET_BASE_PATH;
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('contestNames', () => {
    it('loads contest names from the bundled data file', () => {
      expect((service as any).contestNames['01295000']).toBe('BARMM REGIONAL PARLIAMENTARY POLITICAL PARTY');
    });

    it('prefers CONTEST_NAMES_PATH when set', async () => {
      const tmpPath = path.join(os.tmpdir(), `contest-names-${Date.now()}.json`);
      fs.writeFileSync(tmpPath, JSON.stringify({ '12345678': 'TEST CONTEST' }));
      process.env.CONTEST_NAMES_PATH = tmpPath;
      try {
        const module = await Test.createTestingModule({
          providers: [ResultsService],
        }).compile();
        const svc = module.get<ResultsService>(ResultsService);
        expect((svc as any).contestNames['12345678']).toBe('TEST CONTEST');
      } finally {
        delete process.env.CONTEST_NAMES_PATH;
        fs.unlinkSync(tmpPath);
      }
    });
  });

  describe('categoryFromCode', () => {
    it('should return Senator for code 00399000', () => {
      const result = (service as any).categoryFromCode('00399000');
      expect(result).toBe('Senator');
    });

    it('should return Governor for code 00401000', () => {
      const result = (service as any).categoryFromCode('00401000');
      expect(result).toBe('Governor');
    });

    it('should return Mayor for code 00801010', () => {
      const result = (service as any).categoryFromCode('00801010');
      expect(result).toBe('Mayor');
    });

    it('should return Unknown for unrecognized prefix', () => {
      const result = (service as any).categoryFromCode('99900000');
      expect(result).toBe('Unknown');
    });

    it('should handle empty string', () => {
      const result = (service as any).categoryFromCode('');
      expect(result).toBe('Unknown');
    });

    it('should handle numeric input', () => {
      const result = (service as any).categoryFromCode(399000);
      expect(result).toBe('Unknown');
    });

    it('should return Vice Governor for code 005', () => {
      const result = (service as any).categoryFromCode('00501000');
      expect(result).toBe('Vice Governor');
    });

    it('should return Councilor for code 010', () => {
      const result = (service as any).categoryFromCode('01001001');
      expect(result).toBe('Councilor');
    });

    it('should return Party List for code 011', () => {
      const result = (service as any).categoryFromCode('01101000');
      expect(result).toBe('Party List');
    });

    it('should return BARMM REGIONAL PARLIAMENT for code 012', () => {
      const result = (service as any).categoryFromCode('01295000');
      expect(result).toBe('BARMM REGIONAL PARLIAMENT');
    });

    it('should return PARLIAMENTARY SECTORAL REPRESENTATIVE for code 013', () => {
      const result = (service as any).categoryFromCode('01395000');
      expect(result).toBe('PARLIAMENTARY SECTORAL REPRESENTATIVE');
    });

    it('should return PARLIAMENTARY SECTORAL REPRESENTATIVE for code 014', () => {
      const result = (service as any).categoryFromCode('01495000');
      expect(result).toBe('PARLIAMENTARY SECTORAL REPRESENTATIVE');
    });

    it('should return PARLIAMENTARY SECTORAL REPRESENTATIVE for code 015', () => {
      const result = (service as any).categoryFromCode('01595000');
      expect(result).toBe('PARLIAMENTARY SECTORAL REPRESENTATIVE');
    });

    it('should return PARLIAMENTARY SECTORAL REPRESENTATIVE for code 016', () => {
      const result = (service as any).categoryFromCode('01695000');
      expect(result).toBe('PARLIAMENTARY SECTORAL REPRESENTATIVE');
    });

    it('should return PARLIAMENTARY SECTORAL REPRESENTATIVE for code 017', () => {
      const result = (service as any).categoryFromCode('01795000');
      expect(result).toBe('PARLIAMENTARY SECTORAL REPRESENTATIVE');
    });

    it('should return LEGISLATIVE DISTRICT REPRESENTATIVE for code 018', () => {
      const result = (service as any).categoryFromCode('01807001');
      expect(result).toBe('LEGISLATIVE DISTRICT REPRESENTATIVE');
    });
  });

  describe('buildContestQuery', () => {
    it('should build correct SQL with no params (national)', () => {
      const { sql } = (service as any).buildContestQuery({});
      expect(sql).toContain("SELECT DISTINCT contest_code FROM './apps/etl/output/national/**/*.parquet'");
    });

    it('should build correct SQL with region filter', () => {
      const { sql, level } = (service as any).buildContestQuery({ reg: 'NCR' });
      expect(sql).toContain("reg_name = 'NCR'");
      expect(level).toBe('region');
    });

    it('should build correct SQL with region + province filter', () => {
      const { sql, level } = (service as any).buildContestQuery({ reg: 'CAR', prv: 'BENGUET' });
      expect(sql).toContain("reg_name = 'CAR'");
      expect(sql).toContain("prv_name = 'BENGUET'");
      expect(level).toBe('province');
    });

    it('should reject barangay without mun/prv/reg', () => {
      expect(() => (service as any).buildContestQuery({ brgy: 'SAN ISIDRO' }))
        .toThrow(BadRequestException);
    });

    it('should reject municipality without prv/reg', () => {
      expect(() => (service as any).buildContestQuery({ mun: 'MANILA' }))
        .toThrow(BadRequestException);
    });

    it('should reject province without reg', () => {
      expect(() => (service as any).buildContestQuery({ prv: 'BENGUET' }))
        .toThrow(BadRequestException);
    });

    it('should accept full chain: reg + prv + mun + brgy', () => {
      const { sql, level } = (service as any).buildContestQuery({
        reg: 'NCR', prv: 'METRO MANILA', mun: 'MANILA', brgy: 'SAN ISIDRO',
      });
      expect(level).toBe('barangay');
      expect(sql).toContain("brgy_name = 'SAN ISIDRO'");
      expect(sql).toContain("mun_name = 'MANILA'");
      expect(sql).toContain("prv_name = 'METRO MANILA'");
      expect(sql).toContain("reg_name = 'NCR'");
    });
  });

  describe('buildQuery', () => {
    it('should generate correct SQL for national level', () => {
      const { sql, level } = (service as any).buildQuery({ level: 'national' });
      expect(sql).toContain("FROM './apps/etl/output/national/**/*.parquet'");
      expect(sql).toContain('SELECT contest_code');
      expect(sql).toContain('GROUP BY contest_code');
      expect(sql).toContain('ORDER BY contest_code');
      expect(level).toBe('national');
    });

    it('should add WHERE clause for region filter', () => {
      const { sql } = (service as any).buildQuery({ level: 'region', reg: 'NCR' });
      expect(sql).toContain("reg_name = 'NCR'");
    });

    it('should add multiple WHERE conditions', () => {
      const { sql } = (service as any).buildQuery({
        level: 'province',
        reg: 'NCR',
        prv: 'METRO MANILA',
        contest: '00399000',
      });
      expect(sql).toContain("reg_name = 'NCR'");
      expect(sql).toContain("prv_name = 'METRO MANILA'");
      expect(sql).toContain('CAST(contest_code AS INTEGER) = 399000');
    });

    it('should add national_only filter for Senator and Party List', () => {
      const { sql } = (service as any).buildQuery({
        level: 'national',
        national_only: 'true',
      });
      expect(sql).toContain("LIKE '003%'");
      expect(sql).toContain("LIKE '011%'");
      expect(sql).toContain('contest_code');
    });

    it('should not add national_only filter when flag is false', () => {
      const { sql } = (service as any).buildQuery({ level: 'national' });
      expect(sql).not.toContain("LIKE '003%'");
      expect(sql).not.toContain("LIKE '011%'");
    });

    it('should include all geo filters in WHERE clause', () => {
      const { sql } = (service as any).buildQuery({
        level: 'barangay',
        reg: 'NCR',
        prv: 'METRO MANILA',
        mun: 'MANILA',
        brgy: 'SAN ISIDRO',
        vc: 'VC001',
      });
      expect(sql).toContain("reg_name = 'NCR'");
      expect(sql).toContain("prv_name = 'METRO MANILA'");
      expect(sql).toContain("mun_name = 'MANILA'");
      expect(sql).toContain("brgy_name = 'SAN ISIDRO'");
      expect(sql).toContain("pollplace = 'VC001'");
    });

    it('should add WHERE clause for precinct code filter', () => {
      const { sql } = (service as any).buildQuery({ level: 'precinct', pc: '70080006' });
      expect(sql).toContain("precinct_code = '70080006'");
    });
  });

  describe('getDistinctValues', () => {
    it('should throw for invalid level', async () => {
      await expect(service.getDistinctValues('invalid', 'col'))
        .rejects.toThrow(BadRequestException);
      await expect(service.getDistinctValues('invalid', 'col'))
        .rejects.toThrow('Invalid level');
    });
  });
});
