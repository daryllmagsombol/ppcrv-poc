import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { Pool } from 'pg';
import { RedisService } from '../redis/redis.service';

// --- Public response types (unchanged) ---

export interface GeoStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

export type RegionStatus = GeoStatus;
export type ProvinceStatus = GeoStatus;
export type CityStatus = GeoStatus;

export interface VoteShareCandidate {
  name: string;
  party: string;
  votes: number;
  percentage: number;
}

export interface VoteShareResponse {
  contest: string;
  contestName: string;
  totalVotes: number;
  candidates: VoteShareCandidate[];
}

// --- Helpers ---

function buildGeoLevel(params: { reg?: string; prv?: string; mun?: string }): string {
  if (params.mun) return 'mun';
  if (params.prv) return 'prv';
  if (params.reg) return 'reg';
  return 'nat';
}

function buildDuckdbLevel(params: { reg?: string; prv?: string; mun?: string }): string {
  if (params.mun) return 'municipality';
  if (params.prv) return 'province';
  if (params.reg) return 'region';
  return 'national';
}

function buildGeoKey(level: string, params: { reg?: string; prv?: string; mun?: string }): string {
  // Returns the FULL key suffix including the level segment, matching the
  // seeder's key format `analytics:votes:{contest}:{level}[:{geo}]`.
  switch (level) {
    case 'nat': return ':nat';
    case 'reg': return `:reg:${params.reg}`;
    case 'prv': return `:prv:${params.prv}`;
    case 'mun': return `:mun:${params.mun}`;
    default: return ':nat';
  }
}

// --- DuckDB fallback functions (kept from original for dev mode) ---

function duckdbQuery(sql: string): any[] {
  const output = execFileSync('duckdb', ['-json', '-c', sql], {
    encoding: 'utf-8',
    maxBuffer: 50 * 1024 * 1024,
  });
  return output.trim() ? JSON.parse(output) : [];
}

// --- Hybrid geography status: PostgreSQL totals + DuckDB reported ---

function completionRate(reportedPrecincts: number, totalPrecincts: number): number {
  return totalPrecincts > 0 ? Math.round((reportedPrecincts / totalPrecincts) * 10000) / 100 : 0;
}

async function hybridGeographyStatus(
  pool: Pool,
  parquetBase: string,
  pgWhere: string,
  pgParams: any[],
  selectCol: string,
  duckWhere: string,
): Promise<GeoStatus[]> {
  const glob = `${parquetBase}/precinct/**/*.parquet`;

  const pgSql = `
    SELECT ${selectCol} as name, COUNT(*) as total_precincts
    FROM ref_precincts
    ${pgWhere}
    GROUP BY ${selectCol}
    ORDER BY ${selectCol}
  `.trim().replace(/\s+/g, ' ');

  const duckSql = `
    SELECT ${selectCol} as name,
           COUNT(DISTINCT precinct_code) as reported_precincts,
            COALESCE(SUM(total_votes), 0) as reported_votes
    FROM read_parquet('${glob}')
    ${duckWhere}
    GROUP BY ${selectCol}
    ORDER BY ${selectCol}
  `.trim().replace(/\s+/g, ' ');

  let pgRows: any[] = [];
  let duckRows: any[] = [];
  try {
    const result = await pool.query(pgSql, pgParams);
    pgRows = result.rows;
  } catch (err) {
    console.warn('hybridGeographyStatus: PG query failed, falling back to empty totals:', err);
    pgRows = [];
  }
  try {
    duckRows = duckdbQuery(duckSql);
  } catch (err) {
    console.warn('hybridGeographyStatus: DuckDB query failed, falling back to empty reported:', err);
    duckRows = [];
  }

  const reportedMap = new Map<string, number>();
  for (const r of duckRows) {
    // Zero-report guard: `reported_precincts` (COUNT DISTINCT) measures only
    // "row presence" in Parquet, which cannot distinguish a placeholder/zero-vote
    // dataset from real transmission. `reported_votes` (SUM(total_votes) = 0)
    // is the discriminator: no tallies anywhere in the node => treat as not
    // reported (0%), so the analytics geo-tree/map never shows a misleading
    // 100% before any votes are counted. Trade-off: a node that truly
    // transmitted but has zero total votes across ALL contests also reads 0%
    // (realistically unobservable, since unreported precincts are absent from
    // the CSV rather than zero-vote). See docs/DEV-SETUP.md section 0.
    if (Number(r.reported_votes || 0) <= 0) continue;
    reportedMap.set(String(r.name), Number(r.reported_precincts || 0));
  }

  return pgRows.map((r: any) => {
    const name = String(r.name);
    const totalPrecincts = Number(r.total_precincts);
    const reportedPrecincts = reportedMap.get(name) || 0;
    return { name, totalPrecincts, reportedPrecincts, completionRate: completionRate(reportedPrecincts, totalPrecincts) };
  });
}

function duckdbVoteShare(
  parquetBase: string,
  params: { contest?: string; reg?: string; prv?: string; mun?: string },
): VoteShareResponse {
  const level = buildDuckdbLevel(params);
  const glob = `${parquetBase}/${level}/**/*.parquet`;

  const where: string[] = [];
  if (params.contest) where.push(`LPAD(CAST(contest_code AS VARCHAR), 8, '0') = '${params.contest.replaceAll("'", "''")}'`);
  if (params.reg) where.push(`reg_name = '${params.reg.replaceAll("'", "''")}'`);
  if (params.prv) where.push(`prv_name = '${params.prv.replaceAll("'", "''")}'`);
  if (params.mun) where.push(`mun_name = '${params.mun.replaceAll("'", "''")}'`);

  const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const sql = `
    SELECT candidate_name, party_code, SUM(total_votes) as votes
    FROM '${glob}'
    ${whereClause}
    GROUP BY candidate_name, party_code
    ORDER BY votes DESC
  `.trim().replaceAll(/\s+/g, ' ');

  let rows: any[];
  try {
    rows = duckdbQuery(sql);
  } catch (err) {
    console.warn('duckdbVoteShare: DuckDB query failed, returning empty:', err);
    rows = [];
  }

  const totalVotes = rows.reduce((sum: number, r: any) => sum + Number(r.votes || 0), 0);
  const candidates: VoteShareCandidate[] = rows.map((r: any) => ({
    name: r.candidate_name,
    party: r.party_code || '',
    votes: Number(r.votes),
    percentage: totalVotes > 0 ? Math.round((Number(r.votes) / totalVotes) * 1000) / 10 : 0,
  }));

  return { contest: params.contest || 'all', contestName: '', totalVotes, candidates };
}

// --- Main Service ---

@Injectable()
export class AnalyticsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly parquetBase: string;
  private readonly pool: Pool;
  private redisReady = false;

  constructor(private readonly redis: RedisService) {
    this.parquetBase =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
      password: process.env.PGPASSWORD,
    });
  }

  async onModuleInit(): Promise<void> {
    this.redisReady = await this.redis.isAvailable();
    if (this.redisReady) {
      this.logger.log('Redis available — serving analytics from Redis');
    } else {
      this.logger.warn('Redis unavailable — using hybrid PG+DuckDB fallback');
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  // --- Geography Status ---

  async getGeographyStatus(): Promise<RegionStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus('analytics:geo:regions');
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    return hybridGeographyStatus(this.pool, this.parquetBase, '', [], 'reg_name', '');
  }

  async getProvinceStatus(region: string): Promise<ProvinceStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus(`analytics:geo:province:${region}`);
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    const escRegion = region.replaceAll("'", "''");
    return hybridGeographyStatus(
      this.pool, this.parquetBase,
      'WHERE reg_name = $1', [region], 'prv_name',
      `WHERE reg_name = '${escRegion}'`,
    );
  }

  async getCityStatus(region: string, province: string): Promise<CityStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus(`analytics:geo:city:${region}:${province}`);
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    const escRegion = region.replaceAll("'", "''");
    const escProvince = province.replaceAll("'", "''");
    return hybridGeographyStatus(
      this.pool, this.parquetBase,
      'WHERE reg_name = $1 AND prv_name = $2', [region, province], 'mun_name',
      `WHERE reg_name = '${escRegion}' AND prv_name = '${escProvince}'`,
    );
  }

  // --- Vote Share ---

  async getVoteShare(params: { contest?: string; reg?: string; prv?: string; mun?: string }): Promise<VoteShareResponse> {
    const level = buildGeoLevel(params);
    const geo = buildGeoKey(level, params);
    const contest = params.contest || 'all';
    const key = `analytics:votes:${contest}${geo}`;

    if (this.redisReady) {
      const data = await this.redis.getVoteShare(key);
      if (data) return data;
      // Key not found — return empty (graceful degradation)
      return { contest, contestName: '', totalVotes: 0, candidates: [] };
    }
    return duckdbVoteShare(this.parquetBase, params);
  }
}
