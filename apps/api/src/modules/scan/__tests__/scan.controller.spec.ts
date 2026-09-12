jest.setTimeout(120_000);

import { Test, TestingModule } from '@nestjs/testing';
import { ScanController } from '../scan.controller';
import { ScanService } from '../scan.service';
import { Pool, PoolClient } from 'pg';
import 'reflect-metadata';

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

describe('ScanController', () => {
  let controller: ScanController;
  let service: ScanService;
  let dbAvailable = false;
  let originalPool: Pool;
  let txClient: PoolClient;
  // Resolved from the CURRENT dataset in beforeAll — never hardcode a precinct
  // ID here (dataset swaps change ref_precincts; 01010001 was national-only).
  let precinctId: string;

  beforeAll(async () => {
    dbAvailable = await isDbReachable();
    if (!dbAvailable) return;
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ScanController],
      providers: [ScanService],
    }).compile();
    controller = module.get<ScanController>(ScanController);
    service = module.get<ScanService>(ScanService);
    await service.onModuleInit(); // Ensure table exists
    originalPool = service.getPool();
    const { rows } = await originalPool.query(
      'SELECT acm_id FROM ref_precincts ORDER BY acm_id LIMIT 1',
    );
    precinctId = rows[0]?.acm_id ?? '';
  });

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
  });

  const itDb = (name: string, fn: () => Promise<void>) => {
    it(name, async () => {
      if (!dbAvailable) return; // skip when no PostgreSQL
      await fn();
    });
  };

  it('should be defined', () => {
    // Module creation doesn't need DB; only runtime methods do
    if (!dbAvailable) return;
    expect(controller).toBeDefined();
  });

  describe('POST /api/scan/compare', () => {
    itDb('should return comparison result', async () => {
      const result = await controller.compare({
        precinct_id: precinctId,
        qr_raw_1: '{}',
      });
      expect(result).toHaveProperty('precinct_id', precinctId);
      expect(result).toHaveProperty('has_discrepancy');
    });
  });

  describe('POST /api/scan/parse', () => {
    itDb('should return parsed result without comparison fields', async () => {
      const result = await controller.parse({
        precinct_id: precinctId,
      });
      expect(result).toHaveProperty('precinct_id', precinctId);
      expect(result).toHaveProperty('qr_parsed');
      expect(result).not.toHaveProperty('has_discrepancy');
      expect(result).not.toHaveProperty('db_results');
    });
  });

  describe('POST /api/scan/upload', () => {
    itDb('should upload with the session username and return id', async () => {
      (service as any).pool = originalPool; // upload manages its own transaction
      const uniqueId = `TEST_${Date.now() % 100000}`;
      try {
        const result = await controller.upload(
          {
            precinct_id: uniqueId,
            qr_raw_1: 'test-data',
            has_discrepancy: false,
            scanned_by: 'ignored-by-server',
          },
          { user: { id: 1, username: 'controller-test-volunteer', role: 'VOLUNTEER' } } as any,
        );
        expect(result).toHaveProperty('id');
        expect(result.uploaded).toBe(true);
      } finally {
        await originalPool.query('DELETE FROM scan_records WHERE precinct_id = $1', [uniqueId]);
        (service as any).pool = originalPool;
      }
    });
  });

  describe('GET /api/scan/history', () => {
    itDb('should return array of records', async () => {
      const result = await controller.history('10');
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('GET /api/scan/precinct-status/:id', () => {
    itDb('should return precinct status', async () => {
      const result = await controller.precinctStatus(precinctId);
      expect(result).toHaveProperty('scan_count');
      expect(result).toHaveProperty('validation_status');
    });
  });

  describe('GET /api/scan/precinct/:id/records', () => {
    itDb('should return precinct records', async () => {
      const result = await controller.precinctRecords(precinctId);
      expect(result).toHaveProperty('precinct_id', precinctId);
      expect(result).toHaveProperty('scan_records');
      expect(Array.isArray(result.scan_records)).toBe(true);
    });

    itDb('should return 404 for unknown precinct', async () => {
      try {
        await controller.precinctRecords('ZZZZZZZZ999');
        fail('Expected error was not thrown');
      } catch (err: any) {
        expect(err.message).toContain('not found');
      }
    });
  });

  describe('role metadata', () => {
    it('upload and parse are VOLUNTEER-only; compare and reads stay role-agnostic', () => {
      expect(Reflect.getMetadata('roles', ScanController.prototype.upload)).toEqual(['VOLUNTEER']);
      expect(Reflect.getMetadata('roles', ScanController.prototype.parse)).toEqual(['VOLUNTEER']);
      expect(Reflect.getMetadata('roles', ScanController.prototype.compare)).toBeUndefined();
      expect(Reflect.getMetadata('roles', ScanController.prototype.precinctRecords)).toBeUndefined();
    });
  });
});
