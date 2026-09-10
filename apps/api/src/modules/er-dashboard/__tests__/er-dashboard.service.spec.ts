import { ErDashboardService } from '../er-dashboard.service';
import { ParquetStatusService } from '../../precinct/parquet-status.service';

const mockQuery = jest.fn();
const mockEnd = jest.fn().mockResolvedValue(undefined);

jest.mock('pg', () => ({
  Pool: jest.fn().mockImplementation(() => ({
    query: mockQuery,
    end: mockEnd,
  })),
}));

function createService(): ErDashboardService {
  const parquetStatus = {
    ensureFresh: jest.fn().mockResolvedValue(undefined),
  } as unknown as ParquetStatusService;
  return new ErDashboardService(parquetStatus);
}

describe('ErDashboardService', () => {
  let service: ErDashboardService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = createService();
  });

  it('returns counts for national scope (no filters)', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ count: 5212 }] })
      .mockResolvedValueOnce({ rows: [{ count: 5206 }] })
      .mockResolvedValueOnce({ rows: [{ count: 538 }] });

    const stats = await service.getStats({});

    expect(stats).toEqual({
      totalPrecincts: 5212,
      electronicPrecincts: 5206,
      completeScannedPrecincts: 538,
    });
    expect(mockQuery).toHaveBeenCalledTimes(3);
  });

  it('scopes all three queries when reg is provided', async () => {
    mockQuery
      .mockResolvedValueOnce({ rows: [{ count: 561 }] })
      .mockResolvedValueOnce({ rows: [{ count: 561 }] })
      .mockResolvedValueOnce({ rows: [{ count: 120 }] });

    const stats = await service.getStats({ reg: 'BARMM' });

    expect(stats.totalPrecincts).toBe(561);
    for (const call of mockQuery.mock.calls) {
      const sql = call[0] as string;
      expect(sql).toContain('WHERE r.reg_name = $1');
      expect(call[1]).toEqual(['BARMM']);
    }
  });

  it('applies reg + prv + mun filters with ordered params', async () => {
    mockQuery.mockResolvedValue({ rows: [{ count: 10 }] });

    await service.getStats({ reg: 'BARMM', prv: 'TAWI-TAWI', mun: 'BONGAO' });

    const sql = mockQuery.mock.calls[0][0] as string;
    expect(sql).toContain('r.reg_name = $1');
    expect(sql).toContain('r.prv_name = $2');
    expect(sql).toContain('r.mun_name = $3');
    expect(mockQuery.mock.calls[0][1]).toEqual(['BARMM', 'TAWI-TAWI', 'BONGAO']);
  });

  it('counts complete scans as precincts with >= 2 scan records', async () => {
    mockQuery.mockResolvedValue({ rows: [{ count: 0 }] });

    await service.getStats({});

    const scannedSql = mockQuery.mock.calls[2][0] as string;
    expect(scannedSql).toContain('s.scan_count >= 2');
    expect(scannedSql).toContain('FROM scan_records');
  });

  it('refreshes parquet status before querying', async () => {
    mockQuery.mockResolvedValue({ rows: [{ count: 0 }] });

    await service.getStats({});

    expect(service['parquetStatus'].ensureFresh).toHaveBeenCalled();
  });

  it('returns zeros when tables are empty', async () => {
    mockQuery.mockResolvedValue({ rows: [{ count: 0 }] });

    const stats = await service.getStats({});

    expect(stats).toEqual({
      totalPrecincts: 0,
      electronicPrecincts: 0,
      completeScannedPrecincts: 0,
    });
  });

  it('closes the pool on module destroy', async () => {
    await service.onModuleDestroy();

    expect(mockEnd).toHaveBeenCalledTimes(1);
  });
});
