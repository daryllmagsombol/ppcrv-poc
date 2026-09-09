import { DiscrepancyStatusService } from '../discrepancy-status.service';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';

jest.mock('pg', () => ({ Pool: jest.fn() }));
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

function mockQueryResult(rows: any[]) {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

function qrContest(votes: Record<string, number>): any[] {
  return [
    {
      contest_code: '00000001',
      contest_name: 'Test Contest',
      category: 'Test',
      candidates: Object.entries(votes).map(([candidate, v]) => ({
        candidate,
        party: '',
        votes: v,
      })),
    },
  ];
}

function duckdbRow(precinct: string, candidate: string, votes: number) {
  return { precinct_code: precinct, contest_code: 1, candidate_name: candidate, party_code: '', votes };
}

describe('DiscrepancyStatusService', () => {
  let poolQuery: jest.Mock;
  let client: { query: jest.Mock; release: jest.Mock };
  let service: DiscrepancyStatusService;

  function makeService(poolQuery: jest.Mock) {
    (Pool as unknown as jest.Mock).mockImplementation(() => ({
      query: poolQuery,
      connect: jest.fn().mockResolvedValue(client),
    }));
    const parquetStatus = { onSignatureChange: jest.fn() } as any;
    return new DiscrepancyStatusService(parquetStatus);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    client = { query: jest.fn().mockResolvedValue(mockQueryResult([])), release: jest.fn() };
    poolQuery = jest.fn().mockResolvedValue(mockQueryResult([]));
    service = makeService(poolQuery);
  });

  it('creates the table and registers a signature listener on init', async () => {
    await service.onModuleInit();
    expect(poolQuery).toHaveBeenCalledWith(expect.stringContaining('CREATE TABLE IF NOT EXISTS precinct_discrepancy_status'));
    expect((service as any).parquetStatus.onSignatureChange).toHaveBeenCalled();
  });

  it('recomputes electronic precincts in chunks and clears no-electronic ones', async () => {
    await service.onModuleInit();
    poolQuery.mockReset();
    poolQuery
      .mockResolvedValueOnce(mockQueryResult([{ id: 'NOELEC1' }]))
      .mockResolvedValueOnce(mockQueryResult([]))
      .mockResolvedValueOnce(mockQueryResult([{ id: '01010001' }, { id: '02020002' }]))
      .mockResolvedValueOnce(mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]));
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([
        duckdbRow('01010001', 'Candidate A', 7),
        duckdbRow('02020002', 'Candidate B', 0),
      ]),
    );

    await service.recomputeAll();

    expect(execFileSync).toHaveBeenCalledTimes(1);
    expect(poolQuery).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM precinct_discrepancy_status WHERE precinct_id = ANY($1)'),
      expect.arrayContaining([['NOELEC1']]),
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (precinct_id)'),
      expect.arrayContaining(['01010001', true]),
    );
    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (precinct_id)'),
      expect.arrayContaining(['02020002', false]),
    );
  });

  it('is single-flight: a recompute already in progress is not restarted', async () => {
    await service.onModuleInit();
    poolQuery.mockReset();
    let releaseFirst: () => void;
    const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
    poolQuery.mockImplementation(() => gate.then(() => mockQueryResult([{ id: '01010001' }])));

    const first = service.recomputeAll();
    service.recomputeAll();
    releaseFirst!();
    await first;
    await service.recomputeAll();

    expect((execFileSync as jest.Mock).mock.calls.length).toBe(1);
  });

  it('updateForPrecinct deletes the row when parquet results are absent', async () => {
    await service.updateForPrecinct('01010001', null);
    expect(poolQuery).toHaveBeenCalledWith('DELETE FROM precinct_discrepancy_status WHERE precinct_id = $1', ['01010001']);

    poolQuery.mockClear();
    await service.updateForPrecinct('01010001', []);
    expect(poolQuery).toHaveBeenCalledWith('DELETE FROM precinct_discrepancy_status WHERE precinct_id = $1', ['01010001']);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('updateForPrecinct upserts the latest-2 value vs the given parquet results', async () => {
    poolQuery.mockResolvedValueOnce(
      mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]),
    );
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([duckdbRow('01010001', 'Candidate A', 7)]),
    );

    await service.updateForPrecinct('01010001', [
      { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [{ candidate: 'Candidate A', party: '', votes: 7 }] },
    ]);

    expect(client.query).toHaveBeenCalledWith(
      expect.stringContaining('ON CONFLICT (precinct_id)'),
      expect.arrayContaining(['01010001', true]),
    );
  });

  it('scopes qr fetching to the 2 most recent records per precinct', async () => {
    poolQuery.mockResolvedValueOnce(
      mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]),
    );
    await service.updateForPrecinct('01010001', [
      { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [{ candidate: 'Candidate A', party: '', votes: 7 }] },
    ]);

    const sql = poolQuery.mock.calls[0][0] as string;
    expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY precinct_id ORDER BY scanned_at DESC, id DESC)');
    expect(sql).toContain('rn <= 2');
  });

  it('never rejects when the parquet query fails', async () => {
    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(service.updateForPrecinct('01010001', [
      { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] },
    ])).resolves.toBeUndefined();
  });
});
