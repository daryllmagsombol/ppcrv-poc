import { Injectable, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { ContestResult } from '../scan/interfaces';
import { findDiscrepancies } from '../scan/discrepancy-matcher';
import { CATEGORY_MAP } from '../results/category-map';
import { ParquetStatusService } from './parquet-status.service';

const COMPUTE_CHUNK_SIZE = 100;
const CLEAR_CHUNK_SIZE = 1000;

@Injectable()
export class DiscrepancyStatusService implements OnModuleInit {
  private readonly pool: Pool;
  private readonly parquetGlob: string;
  private readonly contestNames: Record<string, string> = {};
  private recomputePromise: Promise<void> | null = null;
  private recomputeRunning = false;

  constructor(private readonly parquetStatus: ParquetStatusService) {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
    const base =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');
    this.parquetGlob = `${base}/precinct/**/*.parquet`;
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
      CREATE TABLE IF NOT EXISTS precinct_discrepancy_status (
        precinct_id      TEXT PRIMARY KEY,
        has_discrepancy  BOOLEAN NOT NULL,
        computed_at      TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    this.parquetStatus.onSignatureChange(() => this.scheduleRecompute());
  }

  /**
   * Kick a full background recompute after a parquet publish. Single-flight
   * per process: a sweep already in progress is not restarted, and a completed
   * sweep is reused until the next signature trigger. Failures clear the
   * memo so the next trigger retries.
   */
  private scheduleRecompute(): void {
    if (this.recomputeRunning) return;
    this.recomputePromise = null;
    this.recomputeAll().catch(err => {
      console.warn('precinct_discrepancy_status recompute failed:', err?.message || err);
    });
  }

  /**
   * Recompute the persisted discrepancy for every scanned precinct. Precincts
   * without parquet data have their rows cleared (No Data); scanned+electronic
   * precincts are recomputed in chunks with per-chunk upserts so unswept rows
   * keep their last-known value. Single-flight: concurrent and follow-up calls
   * reuse the in-flight or last completed sweep; failures are retried on the
   * next call.
   */
  async recomputeAll(): Promise<void> {
    if (this.recomputePromise) return this.recomputePromise;
    this.recomputeRunning = true;
    this.recomputePromise = this.recomputeOnce().finally(() => {
      this.recomputeRunning = false;
    });
    try {
      await this.recomputePromise;
    } catch (err) {
      this.recomputePromise = null;
      throw err;
    }
  }

  private async recomputeOnce(): Promise<void> {
    const stale = await this.pool.query(
      `SELECT DISTINCT s.precinct_id AS id
       FROM scan_records s
       LEFT JOIN precinct_parquet_status p ON p.precinct_id = s.precinct_id
       WHERE COALESCE(p.has_electronic, false) = false`,
    );
    const staleIds: string[] = stale.rows.map((r: any) => String(r.id));
    for (let i = 0; i < staleIds.length; i += CLEAR_CHUNK_SIZE) {
      await this.pool.query(
        'DELETE FROM precinct_discrepancy_status WHERE precinct_id = ANY($1)',
        [staleIds.slice(i, i + CLEAR_CHUNK_SIZE)],
      );
    }

    const electronic = await this.pool.query(
      `SELECT DISTINCT s.precinct_id AS id
       FROM scan_records s
       JOIN precinct_parquet_status p ON p.precinct_id = s.precinct_id
       WHERE p.has_electronic = true
       ORDER BY id`,
    );
    const electronicIds: string[] = electronic.rows.map((r: any) => String(r.id));
    for (let i = 0; i < electronicIds.length; i += COMPUTE_CHUNK_SIZE) {
      await this.recomputeChunk(electronicIds.slice(i, i + COMPUTE_CHUNK_SIZE));
    }
  }

  /**
   * Persist the any-record discrepancy for one precinct using the parquet
   * results captured by the caller (the upload path's compare step). Empty
   * results clear the row (No Data). Never rejects.
   */
  async updateForPrecinct(precinctId: string, dbResults: ContestResult[] | null): Promise<void> {
    try {
      if (!dbResults || dbResults.length === 0) {
        await this.pool.query('DELETE FROM precinct_discrepancy_status WHERE precinct_id = $1', [precinctId]);
        return;
      }
      const qrByPrecinct = await this.fetchQrResults([precinctId]);
      const records = qrByPrecinct.get(precinctId) || [];
      let hasDiscrepancy = false;
      for (const qr of records) {
        if (findDiscrepancies(qr, dbResults).length > 0) {
          hasDiscrepancy = true;
          break;
        }
      }
      await this.upsert(precinctId, hasDiscrepancy);
    } catch (err) {
      console.warn('precinct_discrepancy_status update failed:', (err as any)?.message || err);
    }
  }

  private async recomputeChunk(ids: string[]): Promise<void> {
    const [qrByPrecinct, dbByPrecinct] = await Promise.all([
      this.fetchQrResults(ids),
      this.fetchParquetResults(ids),
    ]);
    for (const id of ids) {
      const records = qrByPrecinct.get(id) || [];
      const dbResults = dbByPrecinct.get(id) || [];
      let hasDiscrepancy = false;
      for (const qr of records) {
        if (findDiscrepancies(qr, dbResults).length > 0) {
          hasDiscrepancy = true;
          break;
        }
      }
      await this.upsert(id, hasDiscrepancy);
    }
  }

  private async upsert(precinctId: string, hasDiscrepancy: boolean): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(
        `INSERT INTO precinct_discrepancy_status (precinct_id, has_discrepancy)
         VALUES ($1, $2)
         ON CONFLICT (precinct_id) DO UPDATE SET has_discrepancy = $2, computed_at = NOW()`,
        [precinctId, hasDiscrepancy],
      );
    } finally {
      client.release();
    }
  }

  private async fetchQrResults(ids: string[]): Promise<Map<string, ContestResult[][]>> {
    // Only the 2 most recent records per precinct drive the discrepancy flag;
    // older records are audit-only and must not keep a precinct flagged.
    const result = await this.pool.query(
      `SELECT precinct_id, qr_parsed FROM (
         SELECT precinct_id, qr_parsed,
                ROW_NUMBER() OVER (PARTITION BY precinct_id ORDER BY scanned_at DESC, id DESC) AS rn
         FROM scan_records
         WHERE precinct_id = ANY($1) AND qr_parsed IS NOT NULL
       ) ranked
       WHERE rn <= 2`,
      [ids],
    );
    const map = new Map<string, ContestResult[][]>();
    for (const row of result.rows) {
      if (!Array.isArray(row.qr_parsed)) continue;
      const list = map.get(row.precinct_id) || [];
      list.push(row.qr_parsed as ContestResult[]);
      map.set(row.precinct_id, list);
    }
    return map;
  }

  private fetchParquetResults(ids: string[]): Map<string, ContestResult[]> {
    const padded = ids.map(id => String(id).replaceAll("'", "''").padStart(8, '0'));
    const inList = padded.map(code => `'${code}'`).join(', ');
    const sql = [
      `SELECT LPAD(CAST(precinct_code AS VARCHAR), 8, '0') AS precinct_code,`,
      `contest_code, candidate_name, party_code, SUM(total_votes) AS votes`,
      `FROM read_parquet('${this.parquetGlob}')`,
      `WHERE LPAD(CAST(precinct_code AS VARCHAR), 8, '0') IN (${inList})`,
      `GROUP BY 1, contest_code, candidate_name, party_code`,
    ].join('\n');
    const output = execFileSync('duckdb', ['-json'], {
      input: sql,
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const rows = JSON.parse(output) as any[];

    const byPrecinct = new Map<string, Map<string, any[]>>();
    for (const row of rows) {
      const code = String(row.precinct_code);
      if (!byPrecinct.has(code)) byPrecinct.set(code, new Map());
      const byContest = byPrecinct.get(code)!;
      const contest = String(row.contest_code).padStart(8, '0');
      if (!byContest.has(contest)) byContest.set(contest, []);
      byContest.get(contest)!.push(row);
    }

    const result = new Map<string, ContestResult[]>();
    for (const [code, byContest] of byPrecinct) {
      const contests: ContestResult[] = [];
      for (const [contest, candidates] of byContest) {
        contests.push({
          contest_code: contest,
          contest_name: this.resolveContestName(contest),
          category: this.categoryFromCode(contest),
          candidates: candidates.map(c => ({
            candidate: c.candidate_name,
            party: c.party_code || '',
            votes: Number(c.votes),
          })),
        });
      }
      result.set(code, contests);
    }
    return result;
  }

  private categoryFromCode(contestCode: string): string {
    const prefix = contestCode.slice(0, 3);
    return CATEGORY_MAP[prefix] || 'Unknown';
  }

  private resolveContestName(contestCode: string): string {
    return this.contestNames[contestCode] ?? this.categoryFromCode(contestCode);
  }
}
