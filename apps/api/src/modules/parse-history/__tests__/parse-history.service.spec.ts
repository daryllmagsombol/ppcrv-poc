jest.setTimeout(30_000);

import { ParseHistoryService } from '../parse-history.service';

const mockQuery = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({ query: mockQuery })),
}));

function makeService(): ParseHistoryService {
  return new ParseHistoryService();
}

describe('ParseHistoryService (unit)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockReset();
  });

  describe('onModuleInit', () => {
    it('creates parse_history table via DDL', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce(undefined);

      await svc.onModuleInit();

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('CREATE TABLE IF NOT EXISTS parse_history'),
      );
    });
  });

  describe('insertRecord', () => {
    it('inserts with default success status and all optional fields null', async () => {
      const svc = makeService();
      const row = { id: 1, filename: 'results.csv', sha256_hash: 'abc123', csv_row_count: null, parsed_at: '2026-08-06T00:00:00Z', status: 'SUCCESS', error_message: null, etl_version: null };
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const result = await svc.insertRecord({ filename: 'results.csv', sha256Hash: 'abc123' });

      expect(result).toEqual(row);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO parse_history'),
        ['results.csv', 'abc123', null, 'SUCCESS', null, null],
      );
    });

    it('inserts with custom status and error message', async () => {
      const svc = makeService();
      const row = { id: 2, filename: 'results.csv', sha256_hash: 'def456', csv_row_count: null, parsed_at: '2026-08-06T00:00:00Z', status: 'FAILED', error_message: 'Parse error', etl_version: null };
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const result = await svc.insertRecord({ filename: 'results.csv', sha256Hash: 'def456', status: 'FAILED', errorMessage: 'Parse error' });

      expect(result).toEqual(row);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO parse_history'),
        ['results.csv', 'def456', null, 'FAILED', 'Parse error', null],
      );
    });

    it('inserts with row count and etl version', async () => {
      const svc = makeService();
      const row = { id: 3, filename: 'results.csv', sha256_hash: 'ghi789', csv_row_count: 24000000, parsed_at: '2026-08-06T00:00:00Z', status: 'SUCCESS', error_message: null, etl_version: 5 };
      mockQuery.mockResolvedValueOnce({ rows: [row] });

      const result = await svc.insertRecord({ filename: 'results.csv', sha256Hash: 'ghi789', csvRowCount: 24000000, etlVersion: 5 });

      expect(result).toEqual(row);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('INSERT INTO parse_history'),
        ['results.csv', 'ghi789', 24000000, 'SUCCESS', null, 5],
      );
    });
  });

  describe('getLatestParse', () => {
    it('returns formatted last-updated record when found', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({
        rows: [{ parsedAt: '2026-08-06T12:00:00Z', filename: 'results.csv', hash: 'abc123', rowCount: 24000000, version: 3 }],
      });

      const result = await svc.getLatestParse();

      expect(result).toEqual({
        updatedAt: '2026-08-06T12:00:00Z',
        filename: 'results.csv',
        hash: 'abc123',
        rowCount: 24000000,
        version: 3,
      });
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("WHERE status = 'SUCCESS'"),
      );
    });

    it('returns null when no parse records exist', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await svc.getLatestParse();

      expect(result).toBeNull();
    });

    it('only returns successful parses', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await svc.getLatestParse();

      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining("status = 'SUCCESS'"),
      );
    });
  });

  describe('getHistory', () => {
    it('returns parse records when found', async () => {
      const svc = makeService();
      const rows = [
        { id: 1, filename: 'results.csv', sha256_hash: 'abc', csv_row_count: 24000000, parsed_at: '2026-08-06T00:00:00Z', status: 'SUCCESS', error_message: null, etl_version: 3 },
        { id: 2, filename: 'results.csv', sha256_hash: 'def', csv_row_count: 23000000, parsed_at: '2026-08-05T00:00:00Z', status: 'SUCCESS', error_message: null, etl_version: 2 },
      ];
      mockQuery.mockResolvedValueOnce({ rows });

      const result = await svc.getHistory(10);

      expect(result).toEqual(rows);
      expect(mockQuery).toHaveBeenCalledWith(
        expect.stringContaining('SELECT * FROM parse_history'),
        [10],
      );
    });

    it('returns empty array when no records exist', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await svc.getHistory();

      expect(result).toEqual([]);
    });

    it('uses default limit of 20 when not provided', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await svc.getHistory();

      expect(mockQuery).toHaveBeenCalledWith(
        expect.any(String),
        [20],
      );
    });

    it('respects custom limit parameter', async () => {
      const svc = makeService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      await svc.getHistory(5);

      expect(mockQuery).toHaveBeenCalledWith(
        expect.any(String),
        [5],
      );
    });
  });
});
