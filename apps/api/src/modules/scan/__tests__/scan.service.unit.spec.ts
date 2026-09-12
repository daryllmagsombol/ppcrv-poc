import { Test, TestingModule } from '@nestjs/testing';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { ScanService } from '../scan.service';
import { Pool } from 'pg';

jest.setTimeout(30_000);

const mockQuery = jest.fn();
const mockExecFileSync = jest.fn();
const mockClientQuery = jest.fn();
const mockRelease = jest.fn();

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({
    query: mockQuery,
    connect: jest.fn(async () => ({
      query: mockClientQuery,
      release: mockRelease,
    })),
  })),
}));

jest.mock('child_process', () => ({
  execFileSync: (...args: any[]) => mockExecFileSync(...args),
}));

function makeScanService(): ScanService {
  return new ScanService();
}

describe('ScanService (unit — mocks)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery.mockReset();
    mockExecFileSync.mockReset();
    mockClientQuery.mockReset();
    mockRelease.mockReset();
  });

  describe('categoryFromCode', () => {
    it('returns Senator for 003', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('00399000')).toBe('Senator');
    });

    it('returns Governor for 004', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('00401000')).toBe('Governor');
    });

    it('returns Mayor for 008', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('00801010')).toBe('Mayor');
    });

    it('returns Unknown for unrecognized prefix', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('99900000')).toBe('Unknown');
    });

    it('returns Vice Governor for 005', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('00501000')).toBe('Vice Governor');
    });

    it('returns Councilor for 010', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('01001001')).toBe('Councilor');
    });

    it('returns Party List for 011', () => {
      const svc = makeScanService();
      expect((svc as any).categoryFromCode('01101000')).toBe('Party List');
    });
  });

  describe('parseMetadataQr', () => {
    it('parses valid VCM metadata QR', () => {
      const svc = makeScanService();
      const raw = '12,10120012,HASH1,HASH2,RV=922|CB=3|RB=0|VT=0.33';
      const result = (svc as any).parseMetadataQr(raw);

      expect(result).toEqual({
        type: '12',
        precinct_id: '10120012',
        report_hash: 'HASH1',
        result_hash: 'HASH2',
        registered_voters: 922,
        cast_ballots: 3,
        remaining_ballots: 0,
        voter_turnout_pct: 0.33,
      });
    });

    it('returns null for non-metadata text', () => {
      const svc = makeScanService();
      expect((svc as any).parseMetadataQr('NATIONAL\n00399000:1=0|2=0')).toBeNull();
    });

    it('returns null when precinct ID is not 8+ digits', () => {
      const svc = makeScanService();
      expect((svc as any).parseMetadataQr('12,ABC,HASH1,HASH2,RV=922')).toBeNull();
    });

    it('returns null for less than 5 comma parts', () => {
      const svc = makeScanService();
      expect((svc as any).parseMetadataQr('12,10120012,HASH1')).toBeNull();
    });

    it('handles missing stats gracefully', () => {
      const svc = makeScanService();
      const result = (svc as any).parseMetadataQr('12,10120012,HASH1,HASH2,');
      expect(result).not.toBeNull();
      expect(result.registered_voters).toBe(0);
    });

    it('parses BARMM sample metadata without RB stat (defaults to 0)', () => {
      const svc = makeScanService();
      const raw = '23,36070001,693EC3269B5B5B1ADEFC6F9F651CFB192DF73028597B924E440382E472D4F12A,F6D5C2408DA4F971B8CEA00C136C61BD5CA57C5F187FB49878280ECB7DB8208D,RV=50|CB=50|VT=100.00';
      const result = (svc as any).parseMetadataQr(raw);

      expect(result).toEqual({
        type: '23',
        precinct_id: '36070001',
        report_hash: '693EC3269B5B5B1ADEFC6F9F651CFB192DF73028597B924E440382E472D4F12A',
        result_hash: 'F6D5C2408DA4F971B8CEA00C136C61BD5CA57C5F187FB49878280ECB7DB8208D',
        registered_voters: 50,
        cast_ballots: 50,
        remaining_ballots: 0,
        voter_turnout_pct: 100,
      });
    });
  });

  describe('parseVcmFormat', () => {
    it('parses Format A (multi-line VCM receipt)', () => {
      const svc = makeScanService();
      const raw = 'NATIONAL\n00399000:1=100|2=200|3=0';

      const results = (svc as any).parseVcmFormat(raw);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
      expect(results[0].contest_name).toBe('NATIONAL');
      expect(results[0].candidates).toHaveLength(3);
      expect(results[0].candidates[0]).toEqual({
        candidate: 'Position 1',
        party: '',
        votes: 100,
        position: 1,
      });
      expect(results[0].candidates[1].votes).toBe(200);
      expect(results[0].candidates[2]).toEqual({
        candidate: 'Position 3',
        party: '',
        votes: 0,
        position: 3,
      });
    });

    it('parses Format B (single-line VCM receipt)', () => {
      const svc = makeScanService();
      const raw = 'NATIONAL 00399000:1=100|2=200';

      const results = (svc as any).parseVcmFormat(raw);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
      expect(results[0].contest_name).toBe('NATIONAL');
      expect(results[0].candidates).toHaveLength(2);
    });

    it('parses multiple contest data lines (BARMM LOCAL receipt)', () => {
      const svc = makeScanService();
      const raw = [
        'LOCAL',
        '01295000:1=19|2=4|3=6|4=4|5=5|6=4|7=2|8=1',
        '01436005:1=15|2=8|3=6|4=1|5=2|6=8|7=3|8=2',
      ].join('\n');

      const results = (svc as any).parseVcmFormat(raw);

      expect(results).toHaveLength(2);
      expect(results[0].contest_code).toBe('01295000');
      // Resolved from data/contest-names.json
      expect(results[0].contest_name).toBe('BARMM REGIONAL PARLIAMENTARY POLITICAL PARTY');
      expect(results[0].candidates).toHaveLength(8);
      expect(results[0].candidates[0]).toEqual({
        candidate: 'Position 1',
        party: '',
        votes: 19,
        position: 1,
      });
      // Code absent from contest-names.json falls back to the receipt's category line
      expect(results[1].contest_code).toBe('01436005');
      expect(results[1].contest_name).toBe('LOCAL');
      expect(results[1].candidates[0].votes).toBe(15);
    });

    it('skips non-data lines between category and data lines', () => {
      const svc = makeScanService();
      const raw = 'LOCAL\n\n01295000:1=19\njunk line\n01436005:1=15';

      const results = (svc as any).parseVcmFormat(raw);

      expect(results).toHaveLength(2);
      expect(results.map((r: any) => r.contest_code)).toEqual(['01295000', '01436005']);
    });

    it('returns null for non-VCM data', () => {
      const svc = makeScanService();
      expect((svc as any).parseVcmFormat('not-a-vcm-format')).toEqual([]);
    });

    it('returns null when no valid contest_code:votes pattern', () => {
      const svc = makeScanService();
      expect((svc as any).parseVcmFormat('NATIONAL')).toEqual([]);
    });

    it('keeps zero-vote candidates for side-by-side comparison', () => {
      const svc = makeScanService();
      const raw = 'NATIONAL\n00399000:1=0|2=0|3=100';

      const results = (svc as any).parseVcmFormat(raw);

      expect(results[0].candidates).toHaveLength(3);
      expect(results[0].candidates.map((c: any) => c.votes)).toEqual([0, 0, 100]);
    });

    it('handles empty string', () => {
      const svc = makeScanService();
      expect((svc as any).parseVcmFormat('')).toEqual([]);
    });

    it('handles Format B without explicit space separator', () => {
      const svc = makeScanService();
      const raw = 'NATIONAL\n00399000:1=100';

      const results = (svc as any).parseVcmFormat(raw);

      expect(results).toHaveLength(1);
      expect(results[0].candidates).toHaveLength(1);
    });
  });

  describe('resolveContestName', () => {
    const tmpDirs: string[] = [];
    const oldEnv = process.env.CONTEST_NAMES_PATH;

    function makeScanServiceWithNames(names: Record<string, string>): ScanService {
      const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'contest-names-'));
      tmpDirs.push(dir);
      process.env.CONTEST_NAMES_PATH = nodePath.join(dir, 'contest-names.json');
      fs.writeFileSync(process.env.CONTEST_NAMES_PATH, JSON.stringify(names));
      return new ScanService();
    }

    afterEach(() => {
      if (oldEnv === undefined) delete process.env.CONTEST_NAMES_PATH;
      else process.env.CONTEST_NAMES_PATH = oldEnv;
      for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('prefers contest-names.json over the receipt category fallback', () => {
      const svc = makeScanServiceWithNames({ '01295000': 'BARMM PARTY CONTEST' });
      expect((svc as any).resolveContestName('01295000', 'LOCAL')).toBe('BARMM PARTY CONTEST');
    });

    it('falls back to the receipt category when code is unmapped', () => {
      const svc = makeScanServiceWithNames({});
      expect((svc as any).resolveContestName('01436005', 'LOCAL')).toBe('LOCAL');
    });

    it('falls back to national prefix category when no fallback given', () => {
      const svc = makeScanServiceWithNames({});
      expect((svc as any).resolveContestName('00399000')).toBe('Senator');
    });

    it("returns 'Unknown' when nothing matches", () => {
      const svc = makeScanServiceWithNames({});
      expect((svc as any).resolveContestName('99900000')).toBe('Unknown');
    });

    it('continues with category fallback when the names file is missing', () => {
      process.env.CONTEST_NAMES_PATH = '/nonexistent/contest-names.json';
      const svc: any = new ScanService();
      expect(svc.contestNames).toEqual({});
      expect((svc as any).resolveContestName('01295000')).toBe('BARMM REGIONAL PARLIAMENT');
    });
  });

  describe('parseQrData', () => {
    it('parses VCM format QR data', () => {
      const svc = makeScanService();
      const dto = { qr_raw_1: 'NATIONAL\n00399000:1=100|2=200' } as any;

      const results = (svc as any).parseQrData(dto);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
    });

    it('parses JSON format QR data', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: JSON.stringify({
          contest_code: '00399000',
          contest_name: 'Senator',
          candidates: [
            { candidate: 'CANDIDATE A', party: 'IND', votes: 500 },
          ],
        }),
      } as any;

      const results = (svc as any).parseQrData(dto);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
      expect(results[0].candidates[0].candidate).toBe('CANDIDATE A');
    });

    it('falls back to RAW for unparsable data', () => {
      const svc = makeScanService();
      const dto = { qr_raw_1: 'garbage-data-here' } as any;

      const results = (svc as any).parseQrData(dto);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('RAW');
      expect(results[0].candidates[0].candidate).toBe('garbage-data-here');
    });

    it('skips null/empty QR fields', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: null,
        qr_raw_2: 'NATIONAL\n00399000:1=100',
        qr_raw_3: undefined,
      } as any;

      const results = (svc as any).parseQrData(dto);

      expect(results).toHaveLength(1);
    });

    it('skips metadata QR data', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: '12,10120012,HASH1,HASH2,RV=922|CB=3',
        qr_raw_2: 'NATIONAL\n00399000:1=100',
      } as any;

      const results = (svc as any).parseQrData(dto);

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
    });
  });

  describe('extractPrecinctFromQr', () => {
    it('extracts precinct ID from metadata QR', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: 'NATIONAL\n00399000:1=0',
        qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
      } as any;

      const result = svc.extractPrecinctFromQr(dto);

      expect(result).toBe('10120012');
    });

    it('returns null when no metadata QR present', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: 'NATIONAL\n00399000:1=0',
      } as any;

      const result = svc.extractPrecinctFromQr(dto);

      expect(result).toBeNull();
    });

    it('extracts from multi-line metadata', () => {
      const svc = makeScanService();
      const dto = {
        qr_raw_1: '12,10120012,HASH1\n12,10120013,HASH2',
      } as any;

      const result = svc.extractPrecinctFromQr(dto);

      expect(result).toBe('10120012');
    });
  });

  describe('resolveQrPositions', () => {
    it('resolves Position X to candidate names from ref_candidates', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({
        rows: [{ candidate_name: 'ALPHA' }, { candidate_name: 'BRAVO' }, { candidate_name: 'CHARLIE' }],
        rowCount: 3,
      });

      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'NATIONAL',
          category: 'Senator',
          candidates: [
            { candidate: 'Position 1', party: '', votes: 100, position: 1 },
            { candidate: 'Position 2', party: '', votes: 200, position: 2 },
            { candidate: 'Position 3', party: '', votes: 0, position: 3 },
          ],
        },
      ];

      await (svc as any).resolveQrPositions(qr);

      expect(qr[0].candidates[0].candidate).toBe('ALPHA');
      expect(qr[0].candidates[1].candidate).toBe('BRAVO');
      // Position 3 has 0 votes but still resolves (filtered later by VCM format)
      expect(qr[0].candidates[2].candidate).toBe('CHARLIE');
    });

    it('skips contests without Position-based candidates', async () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'NATIONAL',
          category: 'Senator',
          candidates: [
            { candidate: 'NAMED CANDIDATE', party: 'IND', votes: 100 },
          ],
        },
      ];

      await (svc as any).resolveQrPositions(qr);

      expect(mockQuery).not.toHaveBeenCalled();
      expect(qr[0].candidates[0].candidate).toBe('NAMED CANDIDATE');
    });

    it('handles DB error gracefully', async () => {
      const svc = makeScanService();
      mockQuery.mockRejectedValue(new Error('DB error'));

      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'NATIONAL',
          category: 'Senator',
          candidates: [
            { candidate: 'Position 1', party: '', votes: 100, position: 1 },
          ],
        },
      ];

      await expect((svc as any).resolveQrPositions(qr)).resolves.toBeUndefined();

      expect(qr[0].candidates[0].candidate).toBe('Position 1');
    });
  });

  describe('queryPrecinctResults', () => {
    it('filters official results by precinct_code, not pollplace cluster', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({
        rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
        rowCount: 1,
      });
      mockExecFileSync.mockReturnValue(JSON.stringify([
        { contest_code: 399000, candidate_name: 'CANDIDATE A', party_code: 'IND', votes: '2' },
      ]));

      await (svc as any).queryPrecinctResults('01010001');

      const sql = String(mockExecFileSync.mock.calls[0][2].input);
      expect(sql).toContain("precinct_code");
      expect(sql).toContain("'01010001'");
      expect(sql).not.toContain('pollplace =');
    });

    it('returns mapped results for known precinct', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({
        rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
        rowCount: 1,
      });
      mockExecFileSync.mockReturnValue(JSON.stringify([
        { contest_code: 399000, candidate_name: 'CANDIDATE A', party_code: 'IND', votes: '500' },
      ]));

      const results = await (svc as any).queryPrecinctResults('01010001');

      expect(results).toHaveLength(1);
      expect(results[0].contest_code).toBe('00399000');
      expect(results[0].candidates[0].candidate).toBe('CANDIDATE A');
      expect(results[0].candidates[0].votes).toBe(500);
    });

    it('returns empty array for unknown precinct', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

      const results = await (svc as any).queryPrecinctResults('ZZZZZZZZ');

      expect(results).toEqual([]);
    });

    it('handles DuckDB output correctly', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({
        rows: [{ reg_name: 'NCR', prv_name: 'NCR', mun_name: 'NCR', brgy_name: 'NCR', pollplace: 'NCR' }],
        rowCount: 1,
      });
      mockExecFileSync.mockReturnValue(JSON.stringify([
        { contest_code: 399000, candidate_name: 'CANDIDATE A', party_code: '', votes: '300' },
        { contest_code: 399000, candidate_name: 'CANDIDATE B', party_code: 'DEM', votes: '200' },
        { contest_code: 401000, candidate_name: 'CANDIDATE C', party_code: 'IND', votes: '100' },
      ]));

      const results = await (svc as any).queryPrecinctResults('01010001');

      expect(results).toHaveLength(2);
      expect(results[0].candidates).toHaveLength(2);
      expect(results[1].candidates).toHaveLength(1);
    });
  });

  describe('findDiscrepancies', () => {
    it('returns empty when QR matches DB exactly', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
            { candidate: 'BRAVO', party: 'DEM', votes: 300 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
            { candidate: 'BRAVO', party: 'DEM', votes: 300 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('detects vote count mismatches', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 400 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toHaveLength(1);
      expect(result[0]).toEqual({
        contest_code: '00399000',
        contest_name: 'Senator',
        candidate: 'ALPHA',
        qr_votes: 500,
        db_votes: 400,
      });
    });

    it('flags QR contest missing from DB', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];
      const db: any[] = [];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toHaveLength(1);
      expect(result[0].qr_votes).toBe(500);
      expect(result[0].db_votes).toBe(0);
    });

    it('flags DB contest missing from QR', () => {
      const svc = makeScanService();
      const qr: any[] = [];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toHaveLength(1);
      expect(result[0].qr_votes).toBe(0);
      expect(result[0].db_votes).toBe(500);
    });

    it('uses position-based fallback for position-numbered candidates', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'Position 1', party: '', votes: 500, position: 1 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('skips RAW contest entries', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: 'RAW',
          contest_name: 'Unparsed QR Data',
          category: 'Raw',
          candidates: [{ candidate: 'raw data', party: '', votes: 0 }],
        },
      ];
      const db: any[] = [];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('treats zero-vote candidates as matching between QR and DB', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: '', votes: 0 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 0 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('does not flag zero-vote DB candidate absent from QR', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: '', votes: 500 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
            { candidate: 'BETA', party: 'DEM', votes: 0 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('flags QR candidate not found in DB', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'UNKNOWN', party: 'IND', votes: 100 },
          ],
        },
      ];
      const db: any[] = [];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toHaveLength(1);
      expect(result[0].candidate).toBe('UNKNOWN');
      expect(result[0].qr_votes).toBe(100);
      expect(result[0].db_votes).toBe(0);
    });

    it('does not flag zero-vote QR candidate absent from DB', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: '', votes: 500 },
            { candidate: 'Position 2', party: '', votes: 0, position: 2 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toEqual([]);
    });

    it('flags DB candidate not found in QR', () => {
      const svc = makeScanService();
      const qr = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
          ],
        },
      ];
      const db = [
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [
            { candidate: 'ALPHA', party: 'IND', votes: 500 },
            { candidate: 'BONUS', party: 'DEM', votes: 100 },
          ],
        },
      ];

      const result = (svc as any).findDiscrepancies(qr, db);

      expect(result).toHaveLength(1);
      expect(result[0].candidate).toBe('BONUS');
      expect(result[0].qr_votes).toBe(0);
      expect(result[0].db_votes).toBe(100);
    });
  });

  describe('compare', () => {
    it('returns comparison result with parsed QR and DB results', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // resolveQrPositions
      mockExecFileSync.mockReturnValue(JSON.stringify([
        { contest_code: 399000, candidate_name: 'CANDIDATE A', party_code: 'IND', votes: '100' },
      ]));

      const result = await svc.compare({
        precinct_id: '01010001',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.precinct_id).toBe('01010001');
      expect(result.has_discrepancy).toBeDefined();
      expect(result.qr_parsed.length).toBeGreaterThan(0);
    });

    it('auto-detects precinct from metadata QR', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 });
      mockExecFileSync.mockReturnValue(JSON.stringify([]));

      const result = await svc.compare({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
        qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
      });

      expect(result.precinct_id).toBe('10120012');
    });

    it('warns when auto-detect fails', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
      mockExecFileSync.mockReturnValue(JSON.stringify([]));

      const result = await svc.compare({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.precinct_id).toBe('unknown');
      expect(result.warning).toContain('Could not auto-detect precinct');
    });

    it('warns when DuckDB query fails', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 });
      mockExecFileSync.mockImplementation(() => {
        throw new Error('DuckDB unavailable');
      });

      const result = await svc.compare({
        precinct_id: '01010001',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.warning).toContain('Election database query failed');
    });

    it('handles unparsable QR data', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({ rows: [], rowCount: 0 });
      mockExecFileSync.mockReturnValue(JSON.stringify([]));

      const result = await svc.compare({
        precinct_id: 'ZZZZZZZZ',
        qr_raw_1: 'not-valid-data',
      });

      expect(result.qr_parsed).toHaveLength(1);
      expect(result.qr_parsed[0].contest_code).toBe('RAW');
    });
  });

  describe('parse', () => {
    it('returns parsed QR without querying Parquet/DuckDB', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

      const result = await svc.parse({
        precinct_id: '01010001',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.precinct_id).toBe('01010001');
      expect(result.qr_parsed.length).toBeGreaterThan(0);
      expect(result.qr_parsed[0].contest_code).toBe('00399000');
      expect(mockExecFileSync).not.toHaveBeenCalled();
      expect(result).not.toHaveProperty('db_results');
      expect(result).not.toHaveProperty('has_discrepancy');
      expect(result).not.toHaveProperty('discrepancy_details');
    });

    it('auto-detects precinct from metadata QR', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

      const result = await svc.parse({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
        qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
      });

      expect(result.precinct_id).toBe('10120012');
    });

    it('warns when auto-detect fails', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

      const result = await svc.parse({
        precinct_id: 'auto-detect',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.precinct_id).toBe('unknown');
      expect(result.warning).toContain('Could not auto-detect precinct');
    });

    it('includes geography lookup when the precinct is found', async () => {
      const svc = makeScanService();
      // First query = resolveQrPositions (position-based candidates), second = geography
      mockQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 })
        .mockResolvedValueOnce({
          rows: [{ reg_name: 'NCR', prv_name: 'METRO MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1', pollplace: 'VC1' }],
          rowCount: 1,
        });

      const result = await svc.parse({
        precinct_id: '01010001',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.region).toBe('NCR');
      expect(result.province).toBe('METRO MANILA');
      expect(result.pollplace).toBe('VC1');
    });

    it('parses the metadata QR into qr_metadata', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });

      const result = await svc.parse({
        precinct_id: '10120012',
        qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=3',
      });

      expect(result.qr_metadata).toEqual({
        type: '12',
        precinct_id: '10120012',
        report_hash: 'HASH1',
        result_hash: 'HASH2',
        registered_voters: 922,
        cast_ballots: 3,
        remaining_ballots: 0,
        voter_turnout_pct: 0,
      });
    });

    it('survives a geography lookup failure', async () => {
      const svc = makeScanService();
      mockQuery.mockRejectedValue(new Error('DB down'));

      const result = await svc.parse({
        precinct_id: '01010001',
        qr_raw_1: 'NATIONAL\n00399000:1=100',
      });

      expect(result.precinct_id).toBe('01010001');
      expect(result.qr_parsed.length).toBeGreaterThan(0);
    });
  });

  describe('upload', () => {
    /** Chain the transaction client's query results in call order:
        BEGIN, advisory lock, latest-2 SELECT, COUNT, INSERT, COMMIT. */
    function mockTx(
      latestRows: { scanned_by: string | null }[],
      insertId = 1,
    ): void {
      mockClientQuery.mockResolvedValue({ rows: [], rowCount: 0 }); // default (ROLLBACK etc.)
      mockClientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // advisory lock
        .mockResolvedValueOnce({ rows: latestRows, rowCount: latestRows.length }) // latest 2
        .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // COUNT
        .mockResolvedValueOnce({ rows: [{ id: insertId }], rowCount: 1 }) // INSERT
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // COMMIT
    }

    it('inserts the first scan stamped with the authenticated username', async () => {
      const svc = makeScanService();
      mockTx([], 1);

      const result = await svc.upload(
        { precinct_id: '01010001', qr_raw_1: 'test-data', has_discrepancy: false, scanned_by: 'ClientSent' },
        'volunteer1',
      );

      expect(result).toEqual({ id: 1, uploaded: true, validation_status: 'Partial', scan_count: 1 });
      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[12]).toBe('volunteer1'); // scanned_by = session username
    });

    it('rejects with 409 when the requester already appears in the latest 2 records', async () => {
      const svc = makeScanService();
      mockTx([{ scanned_by: 'volunteer1' }]);

      await expect(
        svc.upload({ precinct_id: '01010001', qr_raw_1: 'data' }, 'volunteer1'),
      ).rejects.toMatchObject({
        status: 409,
        message: 'This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan.',
      });

      const sqls = mockClientQuery.mock.calls.map(call => String(call[0]));
      expect(sqls.some(s => s.includes('INSERT INTO scan_records'))).toBe(false);
      expect(sqls.some(s => s.includes('ROLLBACK'))).toBe(true);
      expect(mockRelease).toHaveBeenCalled();
    });

    it('rejects when the requester is the second of the latest 2 records', async () => {
      const svc = makeScanService();
      mockTx([{ scanned_by: 'volunteer2' }, { scanned_by: 'volunteer1' }]);

      await expect(
        svc.upload({ precinct_id: '01010001', qr_raw_1: 'data' }, 'volunteer1'),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('allows a third volunteer whose name is not in the latest 2', async () => {
      const svc = makeScanService();
      mockClientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // advisory lock
        .mockResolvedValueOnce({ rows: [{ scanned_by: 'volunteer1' }, { scanned_by: 'volunteer2' }], rowCount: 2 })
        .mockResolvedValueOnce({ rows: [{ count: '2' }] }) // COUNT
        .mockResolvedValueOnce({ rows: [{ id: 3 }], rowCount: 1 }) // INSERT
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // COMMIT

      const result = await svc.upload({ precinct_id: '01010001', qr_raw_1: 'data-3' }, 'volunteer3');

      expect(result).toEqual({ id: 3, uploaded: true, validation_status: 'Yes', scan_count: 3 });
      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[12]).toBe('volunteer3');
    });

    it('treats legacy Volunteer/NULL rows as no owner (never blocks)', async () => {
      const svc = makeScanService();
      mockTx([{ scanned_by: 'Volunteer' }, { scanned_by: null }], 2);

      const result = await svc.upload({ precinct_id: '01010001', qr_raw_1: 'data' }, 'volunteer1');

      expect(result.uploaded).toBe(true);
      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[12]).toBe('volunteer1');
    });

    it('ignores the client-supplied scanned_by value', async () => {
      const svc = makeScanService();
      mockTx([{ scanned_by: 'ClientSent' }], 5);

      const result = await svc.upload({ precinct_id: '01010001', qr_raw_1: 'data', scanned_by: 'ClientSent' }, 'volunteer9');

      expect(result.uploaded).toBe(true);
      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[12]).toBe('volunteer9');
    });

    it('issues BEGIN, the advisory lock, and COMMIT inside one transaction', async () => {
      const svc = makeScanService();
      mockTx([], 1);

      await svc.upload({ precinct_id: '01010001', qr_raw_1: 'data' }, 'volunteer1');

      const sqls = mockClientQuery.mock.calls.map(call => String(call[0]));
      expect(sqls[0]).toBe('BEGIN');
      expect(sqls[1]).toContain('pg_advisory_xact_lock');
      expect(sqls[2]).toContain('ORDER BY scanned_at DESC, id DESC');
      expect(sqls[2]).toContain('LIMIT 2');
      expect(sqls[sqls.length - 1]).toBe('COMMIT');
      expect(mockRelease).toHaveBeenCalledTimes(1);
    });

    it('extracts VCM metadata from raw QR into report/result hash and turnout columns', async () => {
      const svc = makeScanService();
      mockTx([], 10);

      await svc.upload(
        {
          precinct_id: '01010001',
          qr_raw_1: 'NATIONAL\n00399000:1=100',
          qr_raw_3: '12,10120012,HASH1,HASH2,RV=922|CB=300|RB=5|VT=32.5',
          has_discrepancy: false,
        },
        'volunteer1',
      );

      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[13]).toBe('HASH1'); // report_hash
      expect(insertArgs[14]).toBe('HASH2'); // result_hash
      expect(insertArgs[15]).toBe(922); // registered_voters
      expect(insertArgs[16]).toBe(300); // ballots_counted
    });

    it('stores null metadata columns when no metadata QR is present', async () => {
      const svc = makeScanService();
      mockTx([], 11);

      await svc.upload(
        { precinct_id: '01010001', qr_raw_1: 'NATIONAL\n00399000:1=100', has_discrepancy: false },
        'volunteer1',
      );

      const insertArgs = mockClientQuery.mock.calls[4][1];
      expect(insertArgs[13]).toBeNull();
      expect(insertArgs[14]).toBeNull();
      expect(insertArgs[15]).toBeNull();
      expect(insertArgs[16]).toBeNull();
    });
  });

  describe('upload discrepancy persistence', () => {
    it('calls updateForPrecinct with the compare results after commit', async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // advisory lock
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // latest 2
        .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // COUNT
        .mockResolvedValueOnce({ rows: [{ id: 42 }], rowCount: 1 }) // INSERT
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // COMMIT

      const updateForPrecinct = jest.fn().mockResolvedValue(undefined);
      const svc = new ScanService({ updateForPrecinct } as any);
      await svc.upload(
        {
          precinct_id: '01010001',
          qr_parsed: [{ contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] }],
          db_results: [{ contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] }],
          has_discrepancy: true,
        } as any,
        'volunteer1',
      );

      expect(updateForPrecinct).toHaveBeenCalledWith('01010001', [
        { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] },
      ]);
    });

    it('resolves with the committed result when updateForPrecinct rejects after commit', async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // advisory lock
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // latest 2
        .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // COUNT
        .mockResolvedValueOnce({ rows: [{ id: 77 }], rowCount: 1 }) // INSERT
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // COMMIT

      const updateForPrecinct = jest.fn().mockRejectedValue(new Error('status refresh down'));
      const svc = new ScanService({ updateForPrecinct } as any);

      await expect(
        svc.upload({ precinct_id: '01010001', db_results: null } as any, 'volunteer1'),
      ).resolves.toEqual({ id: 77, uploaded: true, validation_status: 'Partial', scan_count: 1 });

      expect(updateForPrecinct).toHaveBeenCalledWith('01010001', null);
    });

    it('logs a warning (not an error) when the post-commit status refresh fails', async () => {
      mockClientQuery
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // BEGIN
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // advisory lock
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // latest 2
        .mockResolvedValueOnce({ rows: [{ count: '0' }] }) // COUNT
        .mockResolvedValueOnce({ rows: [{ id: 78 }], rowCount: 1 }) // INSERT
        .mockResolvedValueOnce({ rows: [], rowCount: 0 }); // COMMIT

      const updateForPrecinct = jest.fn().mockRejectedValue(new Error('pg unavailable'));
      const svc = new ScanService({ updateForPrecinct } as any);
      const warnSpy = jest.spyOn((svc as any).logger, 'warn');
      const errorSpy = jest.spyOn((svc as any).logger, 'error');

      await svc.upload({ precinct_id: '01010001', db_results: null } as any, 'volunteer1');

      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain('01010001');
      expect(String(warnSpy.mock.calls[0][0])).toContain('pg unavailable');
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  describe('getHistory', () => {
    it('returns array of scan records', async () => {
      const svc = makeScanService();
      const rows = [{ id: 1, precinct_id: '01010001', scanned_at: new Date().toISOString() }];
      mockQuery.mockResolvedValueOnce({ rows });

      const result = await svc.getHistory(10);

      expect(result).toEqual(rows);
      expect(mockQuery).toHaveBeenCalledWith(
        'SELECT * FROM scan_records ORDER BY scanned_at DESC LIMIT $1',
        [10],
      );
    });

    it('returns empty array when no records', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValueOnce({ rows: [] });

      const result = await svc.getHistory(5);

      expect(result).toEqual([]);
    });
  });

  describe('getPrecinctStatus', () => {
    it('derives Partial status from a single scan record', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '1' }] });

      const result = await svc.getPrecinctStatus('01010001');

      expect(result).toEqual({ scan_count: 1, validation_status: 'Partial' });
      expect(mockQuery).toHaveBeenCalledTimes(1);
      expect(mockQuery.mock.calls[0][0]).toContain('FROM scan_records');
    });

    it('derives Yes status from two scan records', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '2' }] });

      const result = await svc.getPrecinctStatus('01010001');

      expect(result).toEqual({ scan_count: 2, validation_status: 'Yes' });
    });

    it('returns No status for unknown precinct', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValueOnce({ rows: [{ count: '0' }] });

      const result = await svc.getPrecinctStatus('ZZZZZZZZ');

      expect(result).toEqual({ scan_count: 0, validation_status: 'No' });
    });
  });

  describe('getPrecinctRecords', () => {
    const GEO_ROWS = [
      { reg_name: 'NCR', prv_name: 'MANILA', mun_name: 'MANILA', brgy_name: 'BRGY1' },
    ];

    /** Mock the live parquet lookup inside getPrecinctRecords:
        queryPrecinctResults re-queries ref_precincts, then runs duckdb. */
    function mockParquet(rows: unknown[]): void {
      mockQuery.mockResolvedValueOnce({ rows: GEO_ROWS, rowCount: 1 });
      mockExecFileSync.mockReturnValueOnce(JSON.stringify(rows));
    }

    it('throws NotFoundException when precinct not found', async () => {
      const svc = makeScanService();
      mockQuery.mockResolvedValueOnce({ rows: [], rowCount: 0 });

      await expect(svc.getPrecinctRecords('ZZZZZZZZ')).rejects.toThrow('Precinct ZZZZZZZZ not found');
    });

    it('limits the records query to the 2 most recent scans', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({ rows: GEO_ROWS, rowCount: 1 }) // geo lookup
        .mockResolvedValueOnce({ rows: [] }); // records query
      mockParquet([]);

      await svc.getPrecinctRecords('01010001');

      const recordsSql = mockQuery.mock.calls[1][0] as string;
      expect(recordsSql).toContain('ORDER BY scanned_at DESC, id DESC');
      expect(recordsSql).toContain('LIMIT 2');
    });

    it('returns precinct with empty scan_records when no scans exist', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: GEO_ROWS,
          rowCount: 1,
        })
        .mockResolvedValueOnce({ rows: [] });
      mockParquet([
        { contest_code: '00399000', candidate_name: 'ALPHA', party_code: 'IND', votes: 5 },
      ]);

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.precinct_id).toBe('01010001');
      expect(result.region).toBe('NCR');
      expect(result.scan_records).toEqual([]);
      expect(result.db_results).toEqual([
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [{ candidate: 'ALPHA', party: 'IND', votes: 5 }],
        },
      ]);
    });

    it('returns db_results null when parquet has no rows for the precinct', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({ rows: GEO_ROWS, rowCount: 1 })
        .mockResolvedValueOnce({ rows: [] });
      mockParquet([]);

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.db_results).toBeNull();
    });

    it('returns db_results null when the parquet query fails', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({ rows: GEO_ROWS, rowCount: 1 })
        .mockResolvedValueOnce({ rows: [] });
      mockQuery.mockResolvedValueOnce({ rows: GEO_ROWS, rowCount: 1 });
      mockExecFileSync.mockImplementationOnce(() => {
        throw new Error('duckdb not found');
      });

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.db_results).toBeNull();
    });

    it('returns scan_records with discrepancy details', async () => {
      const svc = makeScanService();
      const discrepancyData = [
        { contest_code: '00399000', contest_name: 'Senator', candidate: 'ALPHA', qr_votes: 100, db_votes: 90 },
      ];
      mockQuery
        .mockResolvedValueOnce({
          rows: GEO_ROWS,
          rowCount: 1,
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 42,
              scanned_by: 'volunteer1',
              scanned_at: '2025-05-12T08:30:00.000Z',
              has_discrepancy: true,
              discrepancy_details: discrepancyData,
            },
          ],
        });
      mockParquet([]);

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.scan_records).toHaveLength(1);
      expect(result.scan_records[0].id).toBe(42);
      expect(result.scan_records[0].scanned_by).toBe('volunteer1');
      expect(result.scan_records[0].has_discrepancy).toBe(true);
      expect(result.scan_records[0].discrepancy_details).toEqual(discrepancyData);
    });

    it('returns scan_records with null optional fields', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: [{ reg_name: 'NCR', prv_name: 'MANILA', mun_name: null, brgy_name: null }],
          rowCount: 1,
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 1,
              scanned_by: null,
              scanned_at: '2025-01-01T00:00:00.000Z',
              has_discrepancy: false,
              discrepancy_details: null,
            },
          ],
        });
      mockParquet([]);

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.scan_records[0].scanned_by).toBeNull();
      expect(result.scan_records[0].has_discrepancy).toBe(false);
      expect(result.scan_records[0].discrepancy_details).toBeNull();
    });

    it('returns qr_parsed and metadata columns for each scan record', async () => {
      const svc = makeScanService();
      const qrParsed = [
        { contest_code: '00399000', contest_name: 'Senator', category: 'Senator', candidates: [] },
      ];
      mockQuery
        .mockResolvedValueOnce({
          rows: GEO_ROWS,
          rowCount: 1,
        })
        .mockResolvedValueOnce({
          rows: [
            {
              id: 7,
              scanned_by: 'Volunteer',
              scanned_at: '2025-07-01T00:00:00.000Z',
              has_discrepancy: false,
              discrepancy_details: [],
              qr_parsed: qrParsed,
              report_hash: 'HASH1',
              result_hash: 'HASH2',
              registered_voters: 922,
              ballots_counted: 300,
            },
          ],
        });
      mockParquet([
        { contest_code: '00399000', candidate_name: 'ALPHA', party_code: '', votes: 90 },
      ]);

      const result = await svc.getPrecinctRecords('01010001');

      const record = result.scan_records[0];
      expect(record.qr_parsed).toEqual(qrParsed);
      expect(record.report_hash).toBe('HASH1');
      expect(record.result_hash).toBe('HASH2');
      expect(record.registered_voters).toBe(922);
      expect(record.ballots_counted).toBe(300);
      expect(result.db_results).toEqual([
        {
          contest_code: '00399000',
          contest_name: 'Senator',
          category: 'Senator',
          candidates: [{ candidate: 'ALPHA', party: '', votes: 90 }],
        },
      ]);
    });

    it('returns multiple scan records ordered by scanned_at DESC', async () => {
      const svc = makeScanService();
      mockQuery
        .mockResolvedValueOnce({
          rows: GEO_ROWS,
          rowCount: 1,
        })
        .mockResolvedValueOnce({
          rows: [
            { id: 2, scanned_by: 'volunteer2', scanned_at: '2025-06-01T00:00:00.000Z', has_discrepancy: false, discrepancy_details: null },
            { id: 1, scanned_by: 'volunteer1', scanned_at: '2025-05-01T00:00:00.000Z', has_discrepancy: true, discrepancy_details: [] },
          ],
        });
      mockParquet([]);

      const result = await svc.getPrecinctRecords('01010001');

      expect(result.scan_records).toHaveLength(2);
      expect(result.scan_records[0].id).toBe(2);
      expect(result.scan_records[1].id).toBe(1);
    });
  });
});
