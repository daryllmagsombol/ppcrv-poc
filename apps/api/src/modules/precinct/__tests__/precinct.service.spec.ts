import { Test, TestingModule } from '@nestjs/testing';
import { PrecinctService } from '../precinct.service';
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

  beforeEach(async () => {
    jest.clearAllMocks();
    mockQuery = jest.fn();
    (Pool as unknown as jest.Mock).mockImplementation(() => ({
      query: mockQuery,
    }));

    const module: TestingModule = await Test.createTestingModule({
      providers: [PrecinctService],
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

    it('applies validation_status = No via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: 'No' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 0');
    });

    it('applies validation_status = Partial via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: 'Partial' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 1');
    });

    it('applies validation_status = Yes via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: 'Yes' } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) >= 2');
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
