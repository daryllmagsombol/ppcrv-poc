import { Test, TestingModule } from '@nestjs/testing';
import { PrecinctService } from '../precinct.service';
import { ParquetStatusService } from '../parquet-status.service';
import { Pool } from 'pg';

jest.mock('pg', () => ({
  Pool: jest.fn(),
}));

function mockQueryResult(rows: any[]) {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

describe('PrecinctService', () => {
  let service: PrecinctService;
  let mockQuery: jest.Mock;
  let ensureFreshMock: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockQuery = jest.fn();
    (Pool as unknown as jest.Mock).mockImplementation(() => ({
      query: mockQuery,
    }));

    ensureFreshMock = jest.fn().mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PrecinctService,
        { provide: ParquetStatusService, useValue: { ensureFresh: ensureFreshMock } },
      ],
    }).compile();

    service = module.get<PrecinctService>(PrecinctService);
  });

  describe('queryPrecincts', () => {
    it('queries with no filters (default page/limit)', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '100' }]))
        .mockResolvedValueOnce(mockQueryResult([{ acm_id: '01010001' }]));

      const result = await service.queryPrecincts({} as any);

      expect(result.total).toBe(100);
      expect(result.page).toBe(1);
      expect(result.limit).toBe(50);
      expect(result.totalPages).toBe(2);
    });

    it('applies region filter', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '10' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ reg: 'NCR' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      const params = mockQuery.mock.calls[0][1] as any[];
      expect(sql).toContain('reg_name = $1');
      expect(params).toEqual(['NCR']);
    });

    it('applies province filter', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '5' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ prv: 'BENGUET' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('prv_name = $1');
    });

    it('applies municipality filter', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '3' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ mun: 'MANILA' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('mun_name = $1');
    });

    it('applies barangay filter', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '2' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ brgy: 'SAN ISIDRO' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('brgy_name = $1');
    });

    it('applies search filter with ILIKE', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '1' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ search: '0101' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain("ILIKE '%' || $1 || '%'");
    });

    it('applies validation_status = NONE via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['NONE'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 0');
    });

    it('applies validation_status = PARTIAL via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['PARTIAL'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 1');
    });

    it('applies validation_status = COMPLETE via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['COMPLETE'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) >= 2');
    });

    it('applies electronic-data statuses against the presence table', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['WITH_ELECTRONIC', 'NO_ELECTRONIC', 'NO_DATA'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(p.has_electronic, false) = true');
      expect(sql).toContain('COALESCE(p.has_electronic, false) = false');
      expect(sql).toContain('(COALESCE(s.scan_count, 0) = 0 AND COALESCE(p.has_electronic, false) = false)');
      expect(sql).toContain(' OR ');
    });

    it('intersects one scan status with one electronic status', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['PARTIAL', 'WITH_ELECTRONIC'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 1 AND COALESCE(p.has_electronic, false) = true');
    });

    it('intersects the scan-count OR group with a single electronic status', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['PARTIAL', 'COMPLETE', 'WITH_ELECTRONIC'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain(
        '(COALESCE(s.scan_count, 0) = 1 OR COALESCE(s.scan_count, 0) >= 2) AND COALESCE(p.has_electronic, false) = true',
      );
    });

    it('intersects COMPLETE with NO_ELECTRONIC (scanned but no parquet)', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['COMPLETE', 'NO_ELECTRONIC'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) >= 2 AND COALESCE(p.has_electronic, false) = false');
    });

    it('joins the parquet presence table and selects enrichment fields', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);

      const dataSql = mockQuery.mock.calls[1][0] as string;
      expect(dataSql).toContain('LEFT JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id');
      expect(dataSql).toContain('COALESCE(s.scan_count, 0) AS scan_count');
      expect(dataSql).toContain('COALESCE(p.has_electronic, false) AS has_electronic');
      expect(dataSql).toContain('AS validation_status');
    });

    it('joins the discrepancy table and derives display values in SQL', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);

      const dataSql = (mockQuery.mock.calls[1][0] as string).replace(/\s+/g, ' ');
      expect(dataSql).toContain('LEFT JOIN precinct_discrepancy_status d ON d.precinct_id = r.acm_id');
      expect(dataSql).toContain("WHEN d.has_discrepancy = true THEN 'Yes'");
      expect(dataSql).toContain("WHEN d.has_discrepancy = false THEN 'No'");
      expect(dataSql).toContain("ELSE 'No Data' END AS discrepancy");
      expect(dataSql).toContain("THEN 'Received' ELSE 'No Data' END AS transmission_status");
    });

    it('applies the discrepancy filter in SQL', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ discrepancy: 'YES' } as any);
      expect(mockQuery.mock.calls[0][0] as string).toContain('d.has_discrepancy = true');

      mockQuery.mockClear();
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));
      await service.queryPrecincts({ discrepancy: 'NO' } as any);
      expect(mockQuery.mock.calls[0][0] as string).toContain('d.has_discrepancy = false');
    });

    it('refreshes the parquet presence table before querying', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);
      expect(ensureFreshMock).toHaveBeenCalled();
    });

    it('joins scan_records and derives validation_status instead of reading a stored column', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);

      const countSql = mockQuery.mock.calls[0][0] as string;
      const dataSql = mockQuery.mock.calls[1][0] as string;
      for (const sql of [countSql, dataSql]) {
        expect(sql).toContain('LEFT JOIN');
        expect(sql).toContain('FROM scan_records');
        expect(sql).toContain('s.precinct_id = r.acm_id');
        expect(sql).not.toContain('ref_precincts.validation_status');
      }
      expect(dataSql).toContain('AS validation_status');
    });

    it('combines multiple filters', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '5' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ reg: 'NCR', prv: 'METRO MANILA', search: '0101' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      const params = mockQuery.mock.calls[0][1] as any[];
      expect(sql).toContain('reg_name = $1');
      expect(sql).toContain('prv_name = $2');
      expect(sql).toContain('acm_id ILIKE');
      expect(params).toEqual(['NCR', 'METRO MANILA', '0101']);
    });

    it('applies custom page and limit', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '100' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ page: '3', limit: '10' } as any);

      const params = mockQuery.mock.calls[1][1] as any[];
      expect(params).toEqual([10, 20]);
    });

    it('returns paginated response with correct shape', async () => {
      const dataRows = [
        { acm_id: '01010001', reg_name: 'NCR', prv_name: 'METRO MANILA' },
        { acm_id: '01010002', reg_name: 'NCR', prv_name: 'METRO MANILA' },
      ];
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '2' }]))
        .mockResolvedValueOnce(mockQueryResult(dataRows));

      const result = await service.queryPrecincts({} as any);

      expect(result).toEqual({
        rows: dataRows,
        total: 2,
        page: 1,
        limit: 50,
        totalPages: 1,
      });
    });
  });
});
