import { ParquetStatusService } from '../parquet-status.service';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

jest.mock('pg', () => ({ Pool: jest.fn() }));
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

function mockQueryResult(rows: any[]) {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

describe('ParquetStatusService', () => {
  let service: ParquetStatusService;
  let mockQuery: jest.Mock;
  let mockClient: { query: jest.Mock; release: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    mockClient = {
      query: jest.fn().mockResolvedValue(mockQueryResult([])),
      release: jest.fn(),
    };
    mockQuery = jest.fn().mockResolvedValue(mockQueryResult([]));
    (Pool as unknown as jest.Mock).mockImplementation(() => ({
      query: mockQuery,
      connect: jest.fn().mockResolvedValue(mockClient),
    }));
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([{ precinct_code: '01010001' }, { precinct_code: '02020002' }]),
    );
    jest.spyOn(fs, 'statSync').mockReturnValue({ mtimeMs: 111 } as any);
  });

  it('creates the table on module init', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    expect(mockQuery.mock.calls.some(c => String(c[0]).includes('CREATE TABLE IF NOT EXISTS precinct_parquet_status'))).toBe(true);
  });

  it('refreshes the table on first ensureFresh via one DuckDB query and a transaction', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    mockClient.query.mockClear();
    await service.ensureFresh();

    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [cmd, args] = (execFileSync as jest.Mock).mock.calls[0] as any[];
    expect(cmd).toBe('duckdb');
    expect(String(args[0])).toBe('-json');
    expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('UNNEST($1::text[])'),
      expect.arrayContaining([['01010001', '02020002']]),
    );
  });

  it('skips the DuckDB query when the parquet signature is unchanged', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    await service.ensureFresh();
    const callsAfterFirst = (execFileSync as jest.Mock).mock.calls.length;
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBe(callsAfterFirst);
  });

  it('refreshes again when the parquet directory mtime changes', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    await service.ensureFresh();
    const callsAfterFirst = (execFileSync as jest.Mock).mock.calls.length;
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: 222 } as any);
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('notifies signature listeners after a successful refresh only', async () => {
    service = new ParquetStatusService();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const listener = jest.fn();
    service.onSignatureChange(listener);
    await service.onModuleInit();

    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('duckdb missing');
    });
    await service.ensureFresh();
    expect(listener).not.toHaveBeenCalled();

    (execFileSync as jest.Mock).mockImplementation(() =>
      JSON.stringify([{ precinct_code: '01010001' }]),
    );
    await service.ensureFresh();
    expect(listener).toHaveBeenCalledTimes(1);

    await service.ensureFresh();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('a throwing signature listener does not break the refresh or sibling listeners', async () => {
    service = new ParquetStatusService();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const throwing = jest.fn(() => {
      throw new Error('listener boom');
    });
    const sibling = jest.fn();
    service.onSignatureChange(throwing);
    service.onSignatureChange(sibling);
    await service.onModuleInit();
    await service.ensureFresh();
    expect(throwing).toHaveBeenCalledTimes(1);
    expect(sibling).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith('signature listener failed:', 'listener boom');
  });

  it('does not throw when DuckDB fails and retries on the next call', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('duckdb missing');
    });
    await expect(service.ensureFresh()).resolves.toBeUndefined();
    (execFileSync as jest.Mock).mockImplementation(() => '[]');
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBe(2);
    expect(warnSpy).toHaveBeenCalledWith(
      'precinct_parquet_status refresh failed:',
      'duckdb missing',
    );
  });
});
