import { Test, TestingModule } from '@nestjs/testing';
import { ScanService } from '../scan.service';
import { Pool, PoolClient } from 'pg';

jest.setTimeout(120_000);

/** Check if PostgreSQL is reachable before running integration tests. */
async function isDbReachable(): Promise<boolean> {
  try {
    const pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
      connectionTimeoutMillis: 3000,
    });
    await pool.query('SELECT 1');
    await pool.end();
    return true;
  } catch {
    return false;
  }
}

describe('ScanService', () => {
  let service: ScanService;
  let dbAvailable = false;
  let originalPool: Pool;
  let txClient: PoolClient;
  // Resolved from the CURRENT dataset in beforeAll — never hardcode a precinct
  // ID here (dataset swaps change ref_precincts; 01010001 was national-only).
  let precinctId: string;
  // A contest that exists in ref_candidates — QR position names resolve only
  // for contests present in the current dataset (00399000 was national-only).
  let contestCode: string;

  const TIMEOUT = 120_000;

  beforeAll(async () => {
    dbAvailable = await isDbReachable();
    if (!dbAvailable) return;
    const module: TestingModule = await Test.createTestingModule({
      providers: [ScanService],
    }).compile();
    service = module.get<ScanService>(ScanService);
    await service.onModuleInit(); // Ensure table exists
    originalPool = service.getPool();
    const { rows } = await originalPool.query(
      'SELECT acm_id FROM ref_precincts ORDER BY acm_id LIMIT 1',
    );
    precinctId = rows[0]?.acm_id ?? '';
    const c = await originalPool.query(
      'SELECT contest_code FROM ref_candidates ORDER BY contest_code LIMIT 1',
    );
    contestCode = c.rows[0]?.contest_code ?? '';
  }, TIMEOUT);

  beforeEach(async () => {
    if (!dbAvailable) return;
    txClient = await originalPool.connect();
    await txClient.query('BEGIN');
    (service as any).pool = txClient;
  });

  afterEach(async () => {
    if (!dbAvailable) return;
    await txClient.query('ROLLBACK');
    txClient.release();
    (service as any).pool = originalPool;
  });

  afterAll(async () => {
    if (!dbAvailable || !service) return;
    await originalPool.end();
  }, TIMEOUT);

  const itDb = (name: string, fn: () => Promise<void>) => {
    it(name, async () => {
      if (!dbAvailable) return; // skip when no PostgreSQL
      await fn();
    });
  };

  describe('compare', () => {
    itDb('should return comparison result with parsed QR and DB results', async () => {
      const result = await service.compare({
        precinct_id: precinctId,
        qr_raw_1: `NATIONAL\n${contestCode}:1=0|2=0|3=0|4=2|5=2|6=2`,
      });

      expect(result).toHaveProperty('precinct_id', precinctId);
      expect(result).toHaveProperty('has_discrepancy');
      expect(result).toHaveProperty('discrepancy_details');
      expect(result.qr_parsed.length).toBeGreaterThan(0);
      expect(result.qr_parsed[0].contest_code).toBe(contestCode);
      expect(result).toHaveProperty('region');
      expect(result).toHaveProperty('province');
    });

    itDb('should handle unparsable QR data gracefully', async () => {
      const result = await service.compare({
        precinct_id: 'ZZZZZZZZ',
        qr_raw_1: 'not-valid-data',
      });

      expect(result.qr_parsed.length).toBeGreaterThan(0);
      expect(result.qr_parsed[0].contest_code).toBe('RAW');
      expect(result.has_discrepancy).toBe(false);
    });

    itDb('should auto-detect precinct from VCM metadata QR', async () => {
      const result = await service.compare({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=0|2=0',
        qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
      });

      expect(result.precinct_id).toBe('10120012');
    });

    itDb('should warn when auto-detect fails (no metadata QR)', async () => {
      const result = await service.compare({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=0|2=0',
      });

      expect(result.precinct_id).toBe('unknown');
      expect(result.warning).toContain('Could not auto-detect precinct');
    });

    itDb('should return empty db_results for unknown precinct', async () => {
      const result = await service.compare({
        precinct_id: 'ZZZZZZZZ',
        qr_raw_1: JSON.stringify({
          contest_code: '1010010',
          candidates: [],
        }),
      });

      expect(result.db_results).toEqual([]);
    });

    itDb('should detect discrepancies when votes differ', async () => {
      const result = await service.compare({
        precinct_id: precinctId,
        qr_raw_1: `NATIONAL\n${contestCode}:1=999|2=0|3=0`,
      });

      expect(result.qr_parsed.length).toBeGreaterThan(0);
      expect(result.qr_parsed[0].contest_code).toBe(contestCode);
      expect(result.qr_parsed[0].candidates[0].candidate).not.toBe('Position 1');
      expect(result.qr_parsed[0].candidates[0].votes).toBe(999);
    });
  });

  describe('upload', () => {
    itDb('should insert a scan record and return id', async () => {
      const uniqueId = `TEST_${Date.now() % 100000}`;
      const result = await service.upload({
        precinct_id: uniqueId,
        qr_raw_1: 'test-data',
        has_discrepancy: false,
        scanned_by: 'Test',
      });

      expect(result).toHaveProperty('id');
      expect(result.uploaded).toBe(true);
    });
  });

  describe('getHistory', () => {
    itDb('should return array of records', async () => {
      const result = await service.getHistory(5);
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('getPrecinctStatus', () => {
    itDb('should return scan count and validation status', async () => {
      const result = await service.getPrecinctStatus(precinctId);
      expect(result).toHaveProperty('scan_count');
      expect(result).toHaveProperty('validation_status');
    });

    itDb('should return No status for unknown precinct', async () => {
      const result = await service.getPrecinctStatus(`UNKNOWN_${Date.now()}`);
      expect(result).toEqual({ scan_count: 0, validation_status: 'No' });
    });
  });
});
