import { Injectable, OnModuleInit, ConflictException, NotFoundException } from '@nestjs/common';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ScanCompareDto } from './dto/scan-compare.dto';
import { ScanParseDto } from './dto/scan-parse.dto';
import { ScanUploadDto } from './dto/scan-upload.dto';
import { ComparisonResult, ContestResult, CandidateVote, Discrepancy, VcmMetadata, ParseResult } from './interfaces';

@Injectable()
export class ScanService implements OnModuleInit {
  private readonly pool: Pool;
  private readonly parquetBase: string;
  private readonly contestNames: Record<string, string> = {};

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
    this.parquetBase =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');

    // Same map ResultsService uses — resolves contest_code -> official name
    // (covers BARMM contests, which categoryFromCode's national prefixes miss).
    try {
      const namesPath =
        process.env.CONTEST_NAMES_PATH ||
        path.resolve(__dirname, '..', '..', '..', '..', '..', 'data', 'contest-names.json');
      this.contestNames = JSON.parse(fs.readFileSync(namesPath, 'utf-8'));
    } catch {
      console.warn('contest-names.json not found, contest names fall back to code categories');
    }
  }

  async onModuleInit() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS scan_records (
        id                    SERIAL PRIMARY KEY,
        precinct_id           VARCHAR(20) NOT NULL,
        region                VARCHAR(100),
        province              VARCHAR(100),
        municipality          VARCHAR(100),
        barangay              VARCHAR(100),
        qr_raw_1              TEXT,
        qr_raw_2              TEXT,
        qr_raw_3              TEXT,
        qr_parsed             JSONB,
        db_results            JSONB,
        has_discrepancy       BOOLEAN DEFAULT FALSE,
        discrepancy_details   JSONB,
        scanned_by            VARCHAR(100),
        scanned_at            TIMESTAMP DEFAULT NOW(),
        report_hash           TEXT,
        result_hash           TEXT,
        registered_voters     INTEGER,
        ballots_counted       INTEGER
      )
    `);

    // Boot-time migration for tables created before the metadata columns
    await this.pool.query(`
      ALTER TABLE scan_records ADD COLUMN IF NOT EXISTS report_hash TEXT;
      ALTER TABLE scan_records ADD COLUMN IF NOT EXISTS result_hash TEXT;
      ALTER TABLE scan_records ADD COLUMN IF NOT EXISTS registered_voters INTEGER;
      ALTER TABLE scan_records ADD COLUMN IF NOT EXISTS ballots_counted INTEGER;
    `);

    await this.pool.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'ref_precincts' AND column_name = 'is_validated'
        ) AND NOT EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_name = 'ref_precincts' AND column_name = 'validation_status'
        ) THEN
          ALTER TABLE ref_precincts RENAME COLUMN is_validated TO validation_status;
        END IF;
      END $$;
    `);
  }

  getPool(): Pool {
    return this.pool;
  }

  async compare(dto: ScanCompareDto): Promise<ComparisonResult> {
    let warning: string | undefined;

    // Auto-detect precinct from QR if not provided
    let precinctId = dto.precinct_id;
    if (precinctId === 'auto-detect' || !precinctId) {
      const detected = this.extractPrecinctFromQr(dto);
      if (detected) {
        precinctId = detected;
      } else {
        precinctId = 'unknown';
        warning = 'Could not auto-detect precinct from scanned QR codes. Did you scan a metadata QR?';
      }
    }

    const qrParsed = this.parseQrData(dto);

    // Query DuckDB for election results
    let dbResults: ContestResult[] = [];
    try {
      dbResults = await this.queryPrecinctResults(precinctId);
    } catch (e: any) {
      warning = `Election database query failed: ${e?.message || e}`;
    }

    // Resolve VCM position numbers to real candidate names
    await this.resolveQrPositions(qrParsed);

    const discrepancies = this.findDiscrepancies(qrParsed, dbResults);

    // Parse metadata QR (try all 3, pick the first match)
    const qrMetadata =
      this.parseMetadataQr(dto.qr_raw_1 || '') ??
      this.parseMetadataQr(dto.qr_raw_2 || '') ??
      this.parseMetadataQr(dto.qr_raw_3 || '') ??
      undefined;

    // Look up geography for the response
    let region, province, municipality, barangay, pollplace;
    try {
      const geo = await this.pool.query(
        `SELECT reg_name, prv_name, mun_name, brgy_name, pollplace
         FROM ref_precincts WHERE acm_id = $1`,
        [precinctId],
      );
      if (geo.rows.length > 0) {
        region = geo.rows[0].reg_name;
        province = geo.rows[0].prv_name;
        municipality = geo.rows[0].mun_name;
        barangay = geo.rows[0].brgy_name;
        pollplace = geo.rows[0].pollplace;
      }
    } catch {
      // Geography lookup is best-effort
    }

    return {
      precinct_id: precinctId,
      region,
      province,
      municipality,
      barangay,
      pollplace,
      qr_parsed: qrParsed,
      qr_metadata: qrMetadata,
      db_results: dbResults,
      has_discrepancy: discrepancies.length > 0,
      discrepancy_details: discrepancies,
      warning,
    };
  }

  /**
   * Parse scanned QR codes without comparing against DB results.
   * Same parsing pipeline as compare(), but no Parquet/DuckDB query and
   * no discrepancy computation — used by the /qr-scanner page.
   */
  async parse(dto: ScanParseDto): Promise<ParseResult> {
    let warning: string | undefined;

    // Auto-detect precinct from QR if not provided
    let precinctId = dto.precinct_id;
    if (precinctId === 'auto-detect' || !precinctId) {
      const detected = this.extractPrecinctFromQr(dto);
      if (detected) {
        precinctId = detected;
      } else {
        precinctId = 'unknown';
        warning = 'Could not auto-detect precinct from scanned QR codes. Did you scan a metadata QR?';
      }
    }

    const qrParsed = this.parseQrData(dto);

    // Resolve VCM position numbers to real candidate names
    await this.resolveQrPositions(qrParsed);

    // Parse metadata QR (try all 3, pick the first match)
    const qrMetadata =
      this.parseMetadataQr(dto.qr_raw_1 || '') ??
      this.parseMetadataQr(dto.qr_raw_2 || '') ??
      this.parseMetadataQr(dto.qr_raw_3 || '') ??
      undefined;

    // Look up geography for the response (best-effort)
    let region, province, municipality, barangay, pollplace;
    try {
      const geo = await this.pool.query(
        `SELECT reg_name, prv_name, mun_name, brgy_name, pollplace
         FROM ref_precincts WHERE acm_id = $1`,
        [precinctId],
      );
      if (geo.rows.length > 0) {
        region = geo.rows[0].reg_name;
        province = geo.rows[0].prv_name;
        municipality = geo.rows[0].mun_name;
        barangay = geo.rows[0].brgy_name;
        pollplace = geo.rows[0].pollplace;
      }
    } catch {
      // Geography lookup is best-effort
    }

    return {
      precinct_id: precinctId,
      region,
      province,
      municipality,
      barangay,
      pollplace,
      qr_parsed: qrParsed,
      qr_metadata: qrMetadata,
      warning,
    };
  }

  async upload(dto: ScanUploadDto): Promise<{ id: number; uploaded: boolean; validation_status: string; scan_count: number }> {
    const countResult = await this.pool.query(
      'SELECT COUNT(*) FROM scan_records WHERE precinct_id = $1',
      [dto.precinct_id],
    );
    const existingCount = Number.parseInt(countResult.rows[0].count, 10);
    if (existingCount >= 2) {
      throw new ConflictException('Precinct already fully validated (2 scans recorded)');
    }

    // Extract VCM metadata (hashes, turnout stats) from the raw QR codes so
    // every scan record carries the report details regardless of which page
    // performed the scan (/compare or /qr-scanner).
    const metadata =
      this.parseMetadataQr(dto.qr_raw_1 || '') ??
      this.parseMetadataQr(dto.qr_raw_2 || '') ??
      this.parseMetadataQr(dto.qr_raw_3 || '') ??
      undefined;

    const result = await this.pool.query(
      `INSERT INTO scan_records 
       (precinct_id, region, province, municipality, barangay,
        qr_raw_1, qr_raw_2, qr_raw_3, qr_parsed, db_results,
        has_discrepancy, discrepancy_details, scanned_by,
        report_hash, result_hash, registered_voters, ballots_counted)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       RETURNING id`,
      [
        dto.precinct_id, dto.region || null, dto.province || null,
        dto.municipality || null, dto.barangay || null,
        dto.qr_raw_1 || null, dto.qr_raw_2 || null, dto.qr_raw_3 || null,
        dto.qr_parsed ? JSON.stringify(dto.qr_parsed) : null,
        dto.db_results ? JSON.stringify(dto.db_results) : null,
        dto.has_discrepancy || false,
        dto.discrepancy_details ? JSON.stringify(dto.discrepancy_details) : null,
        dto.scanned_by || null,
        metadata?.report_hash ?? null,
        metadata?.result_hash ?? null,
        metadata?.registered_voters ?? null,
        metadata?.cast_ballots ?? null,
      ],
    );

    const newCount = existingCount + 1;
    const newStatus = newCount === 1 ? 'Partial' : 'Yes';

    await this.pool.query(
      'UPDATE ref_precincts SET validation_status = $1 WHERE acm_id = $2',
      [newStatus, dto.precinct_id],
    );

    return { id: result.rows[0].id, uploaded: true, validation_status: newStatus, scan_count: newCount };
  }

  async getHistory(limit: number = 50): Promise<any[]> {
    const result = await this.pool.query(
      'SELECT * FROM scan_records ORDER BY scanned_at DESC LIMIT $1',
      [limit],
    );
    return result.rows;
  }

  async getPrecinctStatus(precinctId: string): Promise<{ scan_count: number; validation_status: string }> {
    const countResult = await this.pool.query(
      'SELECT COUNT(*) FROM scan_records WHERE precinct_id = $1',
      [precinctId],
    );
    const scanCount = Number.parseInt(countResult.rows[0].count, 10);

    const statusResult = await this.pool.query(
      'SELECT validation_status FROM ref_precincts WHERE acm_id = $1',
      [precinctId],
    );
    const validationStatus = statusResult.rows.length > 0
      ? statusResult.rows[0].validation_status
      : 'No';

    return { scan_count: scanCount, validation_status: validationStatus };
  }

  async getPrecinctRecords(precinctId: string): Promise<{
    precinct_id: string;
    region: string | null;
    province: string | null;
    municipality: string | null;
    barangay: string | null;
    scan_records: {
      id: number;
      scanned_by: string | null;
      scanned_at: string;
      has_discrepancy: boolean;
      discrepancy_details: unknown;
      qr_parsed: unknown;
      report_hash: string | null;
      result_hash: string | null;
      registered_voters: number | null;
      ballots_counted: number | null;
    }[];
  }> {
    const geo = await this.pool.query(
      `SELECT reg_name, prv_name, mun_name, brgy_name
       FROM ref_precincts WHERE acm_id = $1`,
      [precinctId],
    );

    if (geo.rows.length === 0) {
      throw new NotFoundException(`Precinct ${precinctId} not found`);
    }

    const records = await this.pool.query(
      `SELECT id, scanned_by, scanned_at, has_discrepancy, discrepancy_details,
              qr_parsed, report_hash, result_hash, registered_voters, ballots_counted
       FROM scan_records
       WHERE precinct_id = $1
       ORDER BY scanned_at DESC`,
      [precinctId],
    );

    return {
      precinct_id: precinctId,
      region: geo.rows[0].reg_name,
      province: geo.rows[0].prv_name,
      municipality: geo.rows[0].mun_name,
      barangay: geo.rows[0].brgy_name,
      scan_records: records.rows.map(r => ({
        id: r.id,
        scanned_by: r.scanned_by,
        scanned_at: r.scanned_at,
        has_discrepancy: r.has_discrepancy,
        discrepancy_details: r.discrepancy_details,
        qr_parsed: r.qr_parsed,
        report_hash: r.report_hash,
        result_hash: r.result_hash,
        registered_voters: r.registered_voters,
        ballots_counted: r.ballots_counted,
      })),
    };
  }

  private parseQrData(dto: ScanCompareDto): ContestResult[] {
    const results: ContestResult[] = [];
    for (const raw of [dto.qr_raw_1, dto.qr_raw_2, dto.qr_raw_3]) {
      if (!raw) continue;

      // Skip metadata QR — it's parsed separately as VcmMetadata
      if (this.parseMetadataQr(raw)) continue;

      results.push(...this.parseSingleQr(raw));
    }
    return results;
  }

  /**
   * Parse a single raw QR string: VCM format first, then JSON format
   * (legacy/test data), falling back to a RAW entry when both fail.
   */
  private parseSingleQr(raw: string): ContestResult[] {
    const vcmResults = this.parseVcmFormat(raw);
    if (vcmResults.length > 0) return vcmResults;
    return this.parseJsonFormat(raw);
  }

  private parseJsonFormat(raw: string): ContestResult[] {
    try {
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      return items
        .map(item => this.jsonItemToContestResult(item))
        .filter((item): item is ContestResult => item !== null);
    } catch {
      // Store raw if nothing else works
      return [
        {
          contest_code: 'RAW',
          contest_name: 'Unparsed QR Data',
          category: 'Raw',
          candidates: [{ candidate: raw, party: '', votes: 0 }],
        },
      ];
    }
  }

  private jsonItemToContestResult(item: any): ContestResult | null {
    if (!item.contest_code || !item.candidates) return null;
    return {
      contest_code: String(item.contest_code).padStart(8, '0'),
      contest_name: item.contest_name || String(item.contest_code),
      category: item.category || 'Unknown',
      candidates: item.candidates.map((c: any) => this.jsonCandidateToVote(c)),
    };
  }

  private jsonCandidateToVote(c: any): CandidateVote {
    return {
      candidate: c.candidate || c.name,
      party: c.party || '',
      votes: Number(c.votes) || 0,
    };
  }

  /**
   * Parse VCM report metadata QR (QR3).
   * Format: type,precinct_id,report_hash,result_hash,RV=x|CB=x|RB=x|VT=x
   * Example: 12,10120012,BFB59…,CF765…,RV=922|CB=3|RB=0|VT=0.33
   */
  private parseMetadataQr(raw: string): VcmMetadata | null {
    const text = raw.trim();

    // Format: [type, precinct_id, report_hash, result_hash, RV=x|CB=x|RB=x|VT=x]
    const parts = text.split(',');
    if (parts.length < 5) return null;

    const precinctId = parts[1].trim();
    const reportHash = parts[2]?.trim() || '';
    const resultHash = parts[3]?.trim() || '';
    const statsStr = parts.slice(4).join(',').trim();
    const type = parts[0].trim();

    // Validate: precinct must look like a precinct ID (8+ digits)
    if (!/^\d{8,}$/.test(precinctId)) return null;

    // Parse stats: RV=x|CB=x|RB=x|VT=x
    const stats: Record<string, number> = { RV: 0, CB: 0, RB: 0, VT: 0 };
    const statPairs = statsStr.split('|');
    for (const pair of statPairs) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx === -1) continue;
      const key = pair.slice(0, eqIdx).trim();
      const val = Number.parseFloat(pair.slice(eqIdx + 1).trim());
      if (!Number.isNaN(val) && key in stats) {
        stats[key] = val;
      }
    }

    return {
      type,
      precinct_id: precinctId,
      report_hash: reportHash,
      result_hash: resultHash,
      registered_voters: stats.RV,
      cast_ballots: stats.CB,
      remaining_ballots: stats.RB,
      voter_turnout_pct: stats.VT,
    };
  }

  /**
   * Parse VCM receipt QR format.
   *
   * Supported formats:
   *   Format A (multi-line):
   *     Line 1: Category name (e.g., "NATIONAL", "PARTY LIST", "LOCAL")
   *     Lines 2+: contest_code:position=votes|position=votes|...
   *     (a receipt may carry multiple contest data lines, e.g. BARMM LOCAL)
   *
   *   Format B (single line):
   *     "CATEGORY contest_code:pos=votes|..."
   */
  private parseVcmFormat(raw: string): ContestResult[] {
    const text = raw.trim();
    if (!text) return [];
    let category = '';
    let dataLines: string[] = [];

    const lines = text.split('\n');

    if (lines.length >= 2) {
      // Format A: category on line 1, data on remaining lines
      category = lines[0].trim();
      dataLines = lines.slice(1).map(l => l.trim()).filter(l => l.length > 0);
    } else {
      // Format B: single line — find where "contest_code:" starts
      const colonMatch = /\s(\d+:[0-9|=]+)$/.exec(text);
      if (!colonMatch) return [];

      const colonIndex = text.lastIndexOf(colonMatch[0]);
      category = text.slice(0, colonIndex).trim();
      dataLines = [text.slice(colonIndex).trim()];
    }

    // Parse every data line: contest_code:pos1=votes1|pos2=votes2|...
    const results: ContestResult[] = [];
    for (const dataLine of dataLines) {
      const match = /^(\d+):(.+)$/.exec(dataLine);
      if (!match) continue;

      const contestCode = match[1].padStart(8, '0');
      const pairs = match[2].split('|');

      const candidates = pairs.map(pair => {
          const [pos, votes] = pair.split('=');
          const positionNum = Number.parseInt(pos, 10);
          return {
            candidate: `Position ${pos}`,
            party: '',
            votes: Number(votes) || 0,
            position: Number.isNaN(positionNum) ? undefined : positionNum,
          };
        });

      results.push({
        contest_code: contestCode,
        contest_name: this.resolveContestName(contestCode, category),
        category: this.categoryFromCode(contestCode),
        candidates,
      });
    }

    return results;
  }

  /**
   * Extract precinct ID from VCM metadata QR code.
   * Format: type,precinct_id,report_hash,result_hash,RV=...|CB=...|...
   */
  extractPrecinctFromQr(dto: ScanCompareDto): string | null {
    for (const raw of [dto.qr_raw_1, dto.qr_raw_2, dto.qr_raw_3]) {
      if (!raw) continue;
      const lines = raw.trim().split('\n');
      // Metadata QR is typically the last one and has comma-separated values
      for (const line of lines) {
        const parts = line.split(',');
        if (parts.length >= 2 && /^\d{8,}$/.test(parts[1].trim())) {
          return parts[1].trim();
        }
      }
    }
    return null;
  }

  private async queryPrecinctResults(precinctId: string): Promise<ContestResult[]> {
    // 1. Look up precinct geography from PostgreSQL ref_precincts
    const geoResult = await this.pool.query(
      `SELECT reg_name, prv_name, mun_name, brgy_name, pollplace
       FROM ref_precincts WHERE acm_id = $1`,
      [precinctId],
    );

    if (geoResult.rows.length === 0) {
      return [];
    }

    // 2. Query DuckDB parquet filtered to this exact clustered precinct.
    // The precinct-level Parquet carries a `precinct_code` column, so results
    // are per PRECINCT_CODE — not the poll-place cluster total.
    // Pipe SQL via stdin instead of -c to avoid shell-interpolation vectors
    const glob = `${this.parquetBase}/precinct/**/*.parquet`;
    const precinctCode = precinctId.replaceAll("'", "''").padStart(8, '0');
    const sql = [
      `SELECT contest_code, candidate_name, party_code, SUM(total_votes) as votes`,
      `FROM read_parquet('${glob}')`,
      `WHERE LPAD(CAST(precinct_code AS VARCHAR), 8, '0') = '${precinctCode}'`,
      `GROUP BY contest_code, candidate_name, party_code`,
      `ORDER BY contest_code, candidate_name`,
    ].join('\n');

    const output = execFileSync('duckdb', ['-json'], {
      input: sql,
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const rows = JSON.parse(output);

    const contestMap = new Map<string, any[]>();
    for (const r of rows) {
      const code = String(r.contest_code).padStart(8, '0');
      if (!contestMap.has(code)) contestMap.set(code, []);
      contestMap.get(code)!.push(r);
    }

    const results: ContestResult[] = [];
    for (const [code, contestRows] of contestMap) {
      results.push({
        contest_code: code,
        contest_name: this.resolveContestName(code),
        category: this.categoryFromCode(code),
        candidates: contestRows.map(r => ({
          candidate: r.candidate_name,
          party: r.party_code || '',
          votes: Number(r.votes),
        })),
      });
    }
    return results;
  }

  private categoryFromCode(contestCode: string): string {
    const prefix = contestCode.slice(0, 3);
    const map: Record<string, string> = {
      '003': 'Senator',
      '004': 'Governor',
      '005': 'Vice Governor',
      '006': 'Provincial Board',
      '007': 'House of Reps',
      '008': 'Mayor',
      '009': 'Vice Mayor',
      '010': 'Councilor',
      '011': 'Party List',
    };
    return map[prefix] || 'Unknown';
  }

  /**
   * Resolve a contest code to its official contest name.
   * Precedence: contest-names.json > explicit fallback (e.g. the receipt's
   * category line) > national prefix categories > 'Unknown'.
   */
  private resolveContestName(contestCode: string, fallback?: string): string {
    return this.contestNames[contestCode] ?? fallback ?? this.categoryFromCode(contestCode);
  }

  /**
   * For each parsed VCM result, look up ref_candidates ordered by
   * candidate_code and replace "Position X" with the actual candidate name.
   * Contests not in ref_candidates keep the "Position X" label as-is.
   */
  private async resolveQrPositions(qr: ContestResult[]): Promise<void> {
    for (const contest of qr) {
      const isPositionBased = contest.candidates.some(c =>
        c.candidate.startsWith('Position '),
      );
      if (!isPositionBased) continue;

      try {
        const result = await this.pool.query(
          `SELECT candidate_name FROM ref_candidates
           WHERE contest_code = $1
           ORDER BY position`,
          [contest.contest_code],
        );

        if (result.rows.length === 0) continue;

        // Replace "Position X" with the name at index (X-1), preserve position
        for (const c of contest.candidates) {
          const pos = Number.parseInt(c.candidate.replace('Position ', ''), 10);
          if (!Number.isNaN(pos) && pos >= 1 && pos <= result.rows.length) {
            c.candidate = result.rows[pos - 1].candidate_name;
            c.position = pos; // preserve for position-based fallback matching
          }
        }
      } catch {
        // Name resolution is best-effort
      }
    }
  }

  private findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
    return [
      ...this.findQrToDbDiscrepancies(qr, db),
      ...this.findDbToQrDiscrepancies(db, qr),
    ];
  }

  /**
   * Find a DB candidate matching a QR candidate. Tries name match first,
   * then falls back to position-based matching when the QR candidate has
   * a stored position number.
   */
  private matchDbCandidate(
    dbList: CandidateVote[],
    qrCandidate: CandidateVote,
  ): CandidateVote | undefined {
    // 1. Exact name match
    const byName = dbList.find(c => c.candidate === qrCandidate.candidate);
    if (byName) return byName;

    // 2. Position-based fallback (QR position X → DB index X-1)
    if (qrCandidate.position !== undefined) {
      const idx = qrCandidate.position - 1;
      const byPosition = dbList[idx];
      if (byPosition && byPosition.votes === qrCandidate.votes) {
        // Same position + same vote count → same candidate, different name
        return byPosition;
      }
    }

    return undefined;
  }

  /**
   * Find a QR candidate matching a DB candidate. Same strategy.
   */
  private matchQrCandidate(
    qrList: CandidateVote[],
    dbCandidate: CandidateVote,
    index: number, // position in the DB list (used for fallback)
  ): CandidateVote | undefined {
    // 1. Exact name match
    const byName = qrList.find(c => c.candidate === dbCandidate.candidate);
    if (byName) return byName;

    // 2. Position-based fallback (DB index X → QR position X+1)
    const byPosition = qrList.find(c => c.position === index + 1);
    if (byPosition && byPosition.votes === dbCandidate.votes) {
      return byPosition;
    }

    return undefined;
  }

  private flagQrCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
    return {
      contest_code: contest.contest_code,
      contest_name: contest.contest_name,
      candidate: candidate.candidate,
      qr_votes: candidate.votes,
      db_votes: 0,
    };
  }

  private flagDbCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
    return {
      contest_code: contest.contest_code,
      contest_name: contest.contest_name,
      candidate: candidate.candidate,
      qr_votes: 0,
      db_votes: candidate.votes,
    };
  }

  private flagVoteMismatch(
    contest: ContestResult,
    qrCandidate: CandidateVote,
    dbCandidate: CandidateVote,
  ): Discrepancy {
    return {
      contest_code: contest.contest_code,
      contest_name: contest.contest_name,
      candidate: qrCandidate.candidate,
      qr_votes: qrCandidate.votes,
      db_votes: dbCandidate.votes,
    };
  }

  /**
   * Check QR → DB: flag QR candidates missing or mismatched in DB.
   */
  private findQrToDbDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (const qrContest of qr) {
      // Skip RAW entries — they're unparsed text, not structured vote data
      if (qrContest.contest_code === 'RAW') continue;
      const dbContest = db.find(c => c.contest_code === qrContest.contest_code);
      if (dbContest) {
        discrepancies.push(...this.findQrContestDiscrepancies(qrContest, dbContest));
      } else {
        // QR contest not found in DB at all → flag every candidate
        discrepancies.push(...this.findQrContestMissingInDb(qrContest));
      }
    }
    return discrepancies;
  }

  private findQrContestMissingInDb(qrContest: ContestResult): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (const qrCandidate of qrContest.candidates) {
      if (qrCandidate.candidate === 'Unparsed QR Data') continue;
      // Zero-vs-zero agreement: absent from DB but votes already match at 0
      if (qrCandidate.votes === 0) continue;
      discrepancies.push(this.flagQrCandidateDiscrepancy(qrContest, qrCandidate));
    }
    return discrepancies;
  }

  private findQrContestDiscrepancies(qrContest: ContestResult, dbContest: ContestResult): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (const qrCandidate of qrContest.candidates) {
      if (qrCandidate.candidate === 'Unparsed QR Data') continue;
      const dbCandidate = this.matchDbCandidate(dbContest.candidates, qrCandidate);
      if (!dbCandidate) {
        // Zero-vs-zero agreement: absent from DB but votes already match at 0
        if (qrCandidate.votes === 0) continue;
        // QR candidate missing from DB → flag with db_votes: 0
        discrepancies.push(this.flagQrCandidateDiscrepancy(qrContest, qrCandidate));
      } else if (dbCandidate.votes !== qrCandidate.votes) {
        discrepancies.push(this.flagVoteMismatch(qrContest, qrCandidate, dbCandidate));
      }
    }
    return discrepancies;
  }

  /**
   * Check DB → QR: flag DB candidates not found in QR.
   * VCM receipts include zero-vote candidates, so zero-vs-zero counts as a
   * match; a zero-vote DB candidate absent from QR is not flagged because
   * the vote totals already agree at 0.
   */
  private findDbToQrDiscrepancies(db: ContestResult[], qr: ContestResult[]): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (const dbContest of db) {
      const qrContest = qr.find(c => c.contest_code === dbContest.contest_code);
      if (qrContest) {
        discrepancies.push(...this.findDbContestDiscrepancies(dbContest, qrContest));
      } else {
        // DB contest not found in QR → flag only non-zero candidates
        discrepancies.push(...this.findDbContestMissingInQr(dbContest));
      }
    }
    return discrepancies;
  }

  private findDbContestMissingInQr(dbContest: ContestResult): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (const dbCandidate of dbContest.candidates) {
      if (dbCandidate.votes === 0) continue;
      discrepancies.push(this.flagDbCandidateDiscrepancy(dbContest, dbCandidate));
    }
    return discrepancies;
  }

  private findDbContestDiscrepancies(dbContest: ContestResult, qrContest: ContestResult): Discrepancy[] {
    const discrepancies: Discrepancy[] = [];
    for (let idx = 0; idx < dbContest.candidates.length; idx++) {
      const dbCandidate = dbContest.candidates[idx];
      if (dbCandidate.candidate === 'Unparsed QR Data') continue;
      const qrCandidate = this.matchQrCandidate(qrContest.candidates, dbCandidate, idx);
      if (!qrCandidate) {
        // Zero-vs-zero agreement: absent from QR but votes already match at 0
        if (dbCandidate.votes === 0) continue;
        // DB candidate missing from QR → flag with qr_votes: 0
        discrepancies.push(this.flagDbCandidateDiscrepancy(dbContest, dbCandidate));
      }
    }
    return discrepancies;
  }
}
