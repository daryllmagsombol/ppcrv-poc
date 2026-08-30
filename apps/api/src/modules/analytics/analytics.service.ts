import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { RedisService } from '../redis/redis.service';

// --- Public response types (unchanged) ---

export interface RegionStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

export interface ProvinceStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

export interface CityStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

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

function duckdbGeographyStatus(
  parquetBase: string,
  whereClause: string,
  selectCol: string,
): { name: string; totalPrecincts: number; reportedPrecincts: number; completionRate: number }[] {
  const glob = `${parquetBase}/precinct/**/*.parquet`;
  const sql = `
    SELECT ${selectCol},
           COUNT(*) as total_precincts,
           SUM(CASE WHEN has_votes > 0 THEN 1 ELSE 0 END) as reported_precincts
    FROM (
      SELECT ${selectCol}, pollplace, SUM(total_votes) as has_votes
      FROM '${glob}'
      ${whereClause}
      GROUP BY ${selectCol}, pollplace
    ) sub
    GROUP BY ${selectCol}
    ORDER BY ${selectCol}
  `.trim().replaceAll(/\s+/g, ' ');

  let rows: any[];
  try {
    rows = duckdbQuery(sql);
  } catch {
    rows = [];
  }

  return rows.map((r: any) => ({
    name: r[selectCol],
    totalPrecincts: Number(r.total_precincts),
    reportedPrecincts: Number(r.reported_precincts),
    completionRate: Number(r.total_precincts) > 0
      ? Math.round((Number(r.reported_precincts) / Number(r.total_precincts)) * 100)
      : 0,
  }));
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
  } catch {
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
export class AnalyticsService implements OnModuleInit {
  private readonly logger = new Logger(AnalyticsService.name);
  private readonly parquetBase: string;
  private redisReady = false;

  constructor(private readonly redis: RedisService) {
    this.parquetBase =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');
  }

  async onModuleInit(): Promise<void> {
    this.redisReady = await this.redis.isAvailable();
    if (this.redisReady) {
      this.logger.log('Redis available — serving analytics from Redis');
    } else {
      this.logger.warn('Redis unavailable — using DuckDB fallback');
    }
  }

  // --- Geography Status ---

  async getGeographyStatus(): Promise<RegionStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus('analytics:geo:regions');
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    return duckdbGeographyStatus(this.parquetBase, '', 'reg_name');
  }

  async getProvinceStatus(region: string): Promise<ProvinceStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus(`analytics:geo:province:${region}`);
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    const where = `WHERE reg_name = '${region.replaceAll("'", "''")}'`;
    return duckdbGeographyStatus(this.parquetBase, where, 'prv_name');
  }

  async getCityStatus(region: string, province: string): Promise<CityStatus[]> {
    if (this.redisReady) {
      const data = await this.redis.hgetallGeoStatus(`analytics:geo:city:${region}:${province}`);
      return Object.entries(data).map(([name, d]) => ({ ...d, name }));
    }
    const where = `WHERE reg_name = '${region.replaceAll("'", "''")}' AND prv_name = '${province.replaceAll("'", "''")}'`;
    return duckdbGeographyStatus(this.parquetBase, where, 'mun_name');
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
