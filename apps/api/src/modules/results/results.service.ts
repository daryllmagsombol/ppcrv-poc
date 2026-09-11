import { Injectable, BadRequestException, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { ResultQueryDto } from './dto/result-query.dto';
import { ResultsResponse, CandidateResult, ContestGroup } from './dto/results-response.dto';
import { ContestInfo } from './dto/contest-info.dto';
import { CATEGORY_MAP } from './category-map';

const execFileAsync = promisify(execFile);

interface ContestQueryParams {
  reg?: string;
  prv?: string;
  mun?: string;
  brgy?: string;
}

function padContestCode(code: string | number): string {
  // DuckDB returns contest_code as a number (399000), but JSON map uses 8-digit keys (00399000)
  return String(code).padStart(8, '0');
}

/** Strip leading zeros and parse as integer. */
function cleanContestCode(code: string): number {
  return Number.parseInt(code, 10) || 0;
}

/** Escape single quotes for DuckDB SQL string literals. */
function esc(val: string): string {
  return val.replaceAll("'", "''");
}

const VALID_LEVELS = new Set<string>(['national', 'region', 'province', 'municipality', 'barangay', 'precinct']);

@Injectable()
export class ResultsService implements OnModuleInit {
  private readonly pool: Pool;
  private readonly parquetBase: string;
  private readonly contestNames: Record<string, string> = {};
  private readonly partyMap = new Map<string, string>();

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
    // Default: resolve relative to project root (2 levels up from apps/api/)
    this.parquetBase =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');

    try {
      const namesPath =
        process.env.CONTEST_NAMES_PATH ||
        path.resolve(__dirname, '..', '..', '..', '..', '..', 'data', 'contest-names.json');
      this.contestNames = JSON.parse(fs.readFileSync(namesPath, 'utf-8'));
    } catch {
      console.warn('contest-names.json not found, falling back to contest_code as name');
    }
  }

  async onModuleInit() {
    try {
      const result = await this.pool.query('SELECT parties_code, parties_alias FROM ref_parties');
      for (const row of result.rows) {
        if (row.parties_alias) {
          this.partyMap.set(row.parties_code, row.parties_alias);
        }
      }
    } catch {
      console.warn('ref_parties table not found, party codes will be displayed as-is');
    }
  }

  async queryResults(dto: ResultQueryDto): Promise<ResultsResponse> {
    const { sql, level } = this.buildQuery(dto);

    if (!this.hasParquet(level)) {
      return { level, filters: { level }, contests: [] };
    }

    let rows: any[];
    try {
      const { stdout } = await execFileAsync('duckdb', ['-json', '-c', sql], {
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
      });
      rows = JSON.parse(stdout);
    } catch {
      throw new BadRequestException('Failed to query election results');
    }


    // Group rows by contest_code (padded to 8 digits for JSON map lookup)
    const contestMap = new Map<string, any[]>();
    for (const r of rows) {
      const code = padContestCode(r.contest_code);
      if (!contestMap.has(code)) contestMap.set(code, []);
      contestMap.get(code)!.push(r);
    }

    const filters: Record<string, string> = { level };
    if (dto.contest) filters.contest = dto.contest;
    if (dto.reg) filters.region = dto.reg;
    if (dto.prv) filters.province = dto.prv;
    if (dto.mun) filters.municipality = dto.mun;
    if (dto.brgy) filters.barangay = dto.brgy;
    if (dto.vc) filters.votingCenter = dto.vc;

    const contests: ContestGroup[] = [];

    for (const [code, contestRows] of contestMap) {
      // Sort by votes descending within contest
      contestRows.sort((a, b) => b.votes - a.votes);

      const totalVotes = contestRows.reduce((sum, r) => sum + Number(r.votes || 0), 0);
      const overVotes = contestRows.reduce((s, r) => s + Number(r.total_over_votes || 0), 0);
      const underVotes = contestRows.reduce((s, r) => s + Number(r.total_under_votes || 0), 0);

      const candidates: CandidateResult[] = contestRows.map((r, i) => ({
        rank: i + 1,
        name: r.candidate_name,
        party: this.partyMap.get(r.party_code) || r.party_code || '',
        votes: Number(r.votes),
        percentage: totalVotes > 0 ? Math.round((Number(r.votes) / totalVotes) * 1000) / 10 : 0,
      }));

      contests.push({
        code,
        name: this.contestNames[code] || code,
        category: this.categoryFromCode(code),
        totalVotes,
        candidates,
        totals: { votesCast: totalVotes, overVotes, underVotes },
      });
    }

    return { level, filters, contests };
  }

  /** Return true if the parquet directory for the given level has files. */
  private hasParquet(level: string): boolean {
    const dir = path.resolve(this.parquetBase, level);
    return fs.existsSync(dir);
  }

  async getContestsByGeography(params: ContestQueryParams): Promise<ContestInfo[]> {
    const { sql, level } = this.buildContestQuery(params);
    if (!this.hasParquet(level)) return [];

    let rows: { contest_code: string | number }[];
    try {
      const { stdout } = await execFileAsync('duckdb', ['-json', '-c', sql], {
        encoding: 'utf-8',
        maxBuffer: 50 * 1024 * 1024,
      });
      rows = JSON.parse(stdout);
    } catch {
      throw new BadRequestException('Failed to query contests');
    }


    return rows.map(r => {
      const code = padContestCode(r.contest_code);
      return {
        code,
        name: this.contestNames[code] || code,
        category: this.categoryFromCode(code),
      };
    });
  }

  private buildContestQuery(params: ContestQueryParams): { sql: string; level: string } {
    // M4: Validate partial geo params — reject incomplete ancestor chains
    if (params.brgy && (!params.mun || !params.prv || !params.reg)) {
      throw new BadRequestException(
        'barangay filter requires mun, prv, and reg params',
      );
    }
    if (params.mun && (!params.prv || !params.reg)) {
      throw new BadRequestException(
        'municipality filter requires prv and reg params',
      );
    }
    if (params.prv && !params.reg) {
      throw new BadRequestException(
        'province filter requires reg param',
      );
    }

    let level = 'national';
    if (params.brgy) level = 'barangay';
    else if (params.mun) level = 'municipality';
    else if (params.prv) level = 'province';
    else if (params.reg) level = 'region';

    // Build geo filters in ancestor order (brgy -> mun -> prv -> reg). Only the
    // levels present in the request are included; validation above guarantees
    // the ancestor chain is complete, so non-null assertion is not required.
    const geoValues: Record<string, string> = {};
    if (params.brgy) geoValues.brgy_name = params.brgy;
    if (params.mun) geoValues.mun_name = params.mun;
    if (params.prv) geoValues.prv_name = params.prv;
    if (params.reg) geoValues.reg_name = params.reg;
    const filters = Object.entries(geoValues).map(
      ([col, value]) => `${col} = '${esc(value)}'`,
    );

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(' AND ')}` : '';
    const glob = `${this.parquetBase}/${level}/**/*.parquet`;

    const sql = `SELECT DISTINCT contest_code FROM '${glob}' ${whereClause} ORDER BY contest_code`
      .trim().replaceAll(/\s+/g, ' ');

    return { sql, level };
  }

  async getDistinctValues(level: string, column: string, parents?: Record<string, string>): Promise<string[]> {
    if (!VALID_LEVELS.has(level)) {
      throw new BadRequestException(`Invalid level: ${level}`);
    }

    if (!this.hasParquet(level)) return [];

    const validParents = parents
      ? Object.fromEntries(Object.entries(parents).filter(([_, v]) => v != null))
      : {};
    const whereClause = Object.keys(validParents).length > 0
      ? 'WHERE ' + Object.entries(validParents)
          .map(([k, v]) => `${k} = '${esc(v)}'`)
          .join(' AND ')
      : '';

    const sql = `SELECT DISTINCT ${column} FROM '${this.parquetBase}/${level}/**/*.parquet' ${whereClause} ORDER BY ${column}`;
    let rows: any[];
    try {
      const { stdout } = await execFileAsync('duckdb', ['-json', '-c', sql], { encoding: 'utf-8', maxBuffer: 50 * 1024 * 1024 });
      rows = JSON.parse(stdout);
    } catch {
      throw new BadRequestException('Failed to query distinct values');
    }
    return rows.map(r => r[column]).filter(Boolean);
  }

  private categoryFromCode(contestCode: string | number): string {
    const prefix = String(contestCode).slice(0, 3);
    return CATEGORY_MAP[prefix] || 'Unknown';
  }

  private buildQuery(dto: ResultQueryDto): { sql: string; level: string } {
    const level = dto.level;
    const glob = `${this.parquetBase}/${level}/**/*.parquet`;

    const where: string[] = [];
    if (dto.national_only === 'true') {
      where.push(
        "(LPAD(CAST(contest_code AS VARCHAR), 8, '0') LIKE '003%'"
        + " OR LPAD(CAST(contest_code AS VARCHAR), 8, '0') LIKE '011%')"
      );
    }
    if (dto.contest) where.push(`CAST(contest_code AS INTEGER) = ${cleanContestCode(dto.contest)}`);
    if (dto.reg) where.push(`reg_name = '${esc(dto.reg)}'`);
    if (dto.prv) where.push(`prv_name = '${esc(dto.prv)}'`);
    if (dto.mun) where.push(`mun_name = '${esc(dto.mun)}'`);
    if (dto.brgy) where.push(`brgy_name = '${esc(dto.brgy)}'`);
    if (dto.vc) where.push(`pollplace = '${esc(dto.vc)}'`);
    if (dto.pc) where.push(`precinct_code = '${esc(dto.pc)}'`);

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

    const sql = `
      SELECT contest_code, candidate_name, party_code, SUM(total_votes) as votes,
             SUM(total_over_votes) as total_over_votes,
             SUM(total_under_votes) as total_under_votes
      FROM '${glob}'
      ${whereClause}
      GROUP BY contest_code, candidate_name, party_code
      ORDER BY contest_code, votes DESC
    `.trim().replaceAll(/\s+/g, ' ');

    return { sql, level };
  }
}
