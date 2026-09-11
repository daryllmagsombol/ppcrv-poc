#!/usr/bin/env ts-node
// apps/api/scripts/seed-redis.ts
//
// ETL script: reads Parquet files via DuckDB, pre-computes analytics aggregates,
// and loads them into Redis for production serving.
//
// Usage:
//   REDIS_URL=redis://... PARQUET_BASE_PATH=... npx ts-node scripts/seed-redis.ts
//
// Requires: REDIS_URL environment variable

import { DuckDBInstance } from '@duckdb/node-api';
import Redis from 'ioredis';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';

// ── Config ──────────────────────────────────────────────────────────

const REDIS_URL = process.env.REDIS_URL;
const PARQUET_BASE = process.env.PARQUET_BASE_PATH || path.resolve(__dirname, '..', '..', '..', 'apps', 'etl', 'output');
const CSV_PATH = process.env.CSV_PATH || '';
const CONTEST_NAMES_PATH = process.env.CONTEST_NAMES_PATH || path.resolve(PARQUET_BASE, '..', '..', '..', 'data', 'contest-names.json');

if (!REDIS_URL) {
  console.error('ERROR: REDIS_URL environment variable is required');
  process.exit(1);
}

// ── DuckDB helpers ──────────────────────────────────────────────────

let db: DuckDBInstance | null = null;

async function query(sql: string): Promise<Record<string, any>[]> {
  if (!db) {
    db = await DuckDBInstance.create();
  }
  const conn = await db.connect();
  try {
    const reader = await conn.runAndReadAll(sql);
    return reader.getRowObjectsJson();
  } finally {
    conn.closeSync();
  }
}

function esc(val: string): string {
  return val.replace(/'/g, "''");
}

interface GeoStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

function completionRate(reportedPrecincts: number, totalPrecincts: number): number {
  return totalPrecincts > 0 ? Math.round((reportedPrecincts / totalPrecincts) * 10000) / 100 : 0;
}

// ── Seed functions ──────────────────────────────────────────────────

async function seedContestList(redis: Redis): Promise<number> {
  console.log('Seeding contest list...');

  let names: Record<string, string> = {};
  try {
    names = JSON.parse(fs.readFileSync(CONTEST_NAMES_PATH, 'utf-8'));
    console.log(`  Loaded ${Object.keys(names).length} contest names from JSON`);
  } catch {
    console.warn(`  WARNING: contest-names.json not found at ${CONTEST_NAMES_PATH}, skipping`);
    return 0;
  }

  const entries = Object.entries(names);
  if (entries.length === 0) return 0;

  const pipeline = redis.pipeline();
  for (const [code, name] of entries) {
    pipeline.hset('analytics:contests', code, name);
  }
  await pipeline.exec();
  console.log(`  Loaded ${entries.length} contests into analytics:contests`);
  return entries.length;
}

async function seedGeographyStatus(redis: Redis, pgPool: Pool): Promise<number> {
  console.log('Seeding geography status...');
  let totalKeys = 0;

  // Helper: merge PostgreSQL totals with DuckDB reported counts
  function mergeGeoStatus(
    pgRows: Record<string, any>[],
    duckRows: Record<string, any>[],
    nameCol: string,
  ): GeoStatus[] {
    const reportedMap = new Map<string, number>();
    for (const r of duckRows) {
      // Zero-report guard (purpose of `reported_votes`): presence alone
      // (COUNT DISTINCT precinct_code) cannot distinguish a placeholder/
      // zero-vote dataset from real transmission; SUM(total_votes) = 0 is
      // the discriminator. Report 0% rather than a misleading 100% before
      // any votes are counted. Mirrors the guard in analytics.service.ts
      // DuckDB fallback; see docs/DEV-SETUP.md section 0.
      if (Number(r.reported_votes || 0) <= 0) continue;
      reportedMap.set(String(r[nameCol]), Number(r.reported_precincts || 0));
    }
    return pgRows.map((r) => {
      const name = String(r[nameCol]);
      const totalPrecincts = Number(r.total_precincts || 0);
      const reportedPrecincts = reportedMap.get(name) || 0;
      return { name, totalPrecincts, reportedPrecincts, completionRate: completionRate(reportedPrecincts, totalPrecincts) };
    });
  }

  // ── Regions ──
  console.log('  Regions...');
  const pgRegions = (await pgPool.query(`
    SELECT reg_name, COUNT(*) as total_precincts
    FROM ref_precincts
    GROUP BY reg_name
    ORDER BY reg_name
  `.trim().replace(/\s+/g, ' '))).rows;

  const reportedRegions = await query(`
    SELECT reg_name, COUNT(DISTINCT precinct_code) as reported_precincts,
           COALESCE(SUM(total_votes), 0) as reported_votes
    FROM read_parquet('${esc(levelGlob('precinct'))}', union_by_name=true)
    GROUP BY reg_name
    ORDER BY reg_name
  `.trim().replace(/\s+/g, ' '));

  const regions = mergeGeoStatus(pgRegions, reportedRegions, 'reg_name');

  if (regions.length > 0) {
    const pipeline = redis.pipeline();
    for (const r of regions) {
      pipeline.hset('analytics:geo:regions', r.name, JSON.stringify(r));
    }
    await pipeline.exec();
  }
  totalKeys += regions.length;
  console.log(`  Loaded ${regions.length} regions`);

  // ── Provinces per region ──
  console.log('  Provinces...');
  let provinceCount = 0;
  for (const reg of regions) {
    const pgProvinces = (await pgPool.query(`
      SELECT prv_name, COUNT(*) as total_precincts
      FROM ref_precincts
      WHERE reg_name = $1
      GROUP BY prv_name
      ORDER BY prv_name
    `.trim().replace(/\s+/g, ' '), [reg.name])).rows;

    const reportedProvinces = await query(`
      SELECT prv_name, COUNT(DISTINCT precinct_code) as reported_precincts,
             COALESCE(SUM(total_votes), 0) as reported_votes
      FROM read_parquet('${esc(levelGlob('precinct'))}', union_by_name=true)
      WHERE reg_name = '${esc(reg.name)}'
      GROUP BY prv_name
      ORDER BY prv_name
    `.trim().replace(/\s+/g, ' '));

    const provinces = mergeGeoStatus(pgProvinces, reportedProvinces, 'prv_name');

    if (provinces.length > 0) {
      const pipeline = redis.pipeline();
      const key = `analytics:geo:province:${reg.name}`;
      for (const p of provinces) {
        pipeline.hset(key, p.name, JSON.stringify(p));
      }
      await pipeline.exec();
      provinceCount += provinces.length;
    }
  }
  totalKeys += provinceCount;
  console.log(`  Loaded ${provinceCount} provinces`);

  // ── Cities (single batch query for all cities) ──
  console.log('  Cities (batch query)...');
  let cityCount = 0;

  const pgCities = (await pgPool.query(`
    SELECT reg_name, prv_name, mun_name, COUNT(*) as total_precincts
    FROM ref_precincts
    GROUP BY reg_name, prv_name, mun_name
    ORDER BY reg_name, prv_name, mun_name
  `.trim().replace(/\s+/g, ' '))).rows;

  const reportedCities = await query(`
    SELECT reg_name, prv_name, mun_name, COUNT(DISTINCT precinct_code) as reported_precincts,
           COALESCE(SUM(total_votes), 0) as reported_votes
    FROM read_parquet('${esc(levelGlob('precinct'))}', union_by_name=true)
    GROUP BY reg_name, prv_name, mun_name
    ORDER BY reg_name, prv_name, mun_name
  `.trim().replace(/\s+/g, ' '));

  // Merge by composite key: reg/prv/mun (applies the same zero-vote guard as
  // mergeGeoStatus above — zero-vote groups are excluded from reporting)
  const reportedCityMap = new Map<string, number>();
  for (const r of reportedCities) {
    if (Number(r.reported_votes || 0) <= 0) continue;
    reportedCityMap.set(`${r.reg_name}|${r.prv_name}|${r.mun_name}`, Number(r.reported_precincts || 0));
  }

  // Group cities by region:province and load into Redis
  const cityGroups: Map<string, GeoStatus[]> = new Map();
  for (const c of pgCities) {
    const reg = String(c.reg_name);
    const prv = String(c.prv_name);
    const mun = String(c.mun_name);
    const groupKey = `${reg}:${prv}`;
    const totalPrecincts = Number(c.total_precincts || 0);
    const reportedPrecincts = reportedCityMap.get(`${reg}|${prv}|${mun}`) || 0;
    if (!cityGroups.has(groupKey)) cityGroups.set(groupKey, []);
    cityGroups.get(groupKey)!.push({ name: mun, totalPrecincts, reportedPrecincts, completionRate: completionRate(reportedPrecincts, totalPrecincts) });
  }

  const pipeline = redis.pipeline();
  for (const [groupKey, cities] of cityGroups) {
    const key = `analytics:geo:city:${groupKey}`;
    for (const c of cities) {
      pipeline.hset(key, c.name, JSON.stringify(c));
      cityCount++;
    }
  }
  if (cityCount > 0) await pipeline.exec();
  totalKeys += cityCount;
  console.log(`  Loaded ${cityCount} cities across ${cityGroups.size} province groups`);

  return totalKeys;
}

async function seedVoteShare(redis: Redis): Promise<number> {
  console.log('Seeding vote share (batch mode)...');

  // National: single query for ALL contests
  console.log('  National level...');
  const natRows = await query(`
    SELECT LPAD(CAST(contest_code AS VARCHAR), 8, '0') as contest,
           candidate_name, party_code, SUM(total_votes) as votes
    FROM read_parquet('${esc(levelGlob('national'))}', union_by_name=true)
    GROUP BY contest, candidate_name, party_code
    ORDER BY contest, votes DESC
  `.trim().replace(/\s+/g, ' '));

  let totalKeys = await groupAndLoadVoteShare(redis, natRows, 'nat', null);
  console.log(`  National: ${totalKeys} keys`);

  // Geo levels: single query per level, grouped by contest + geo
  const geoLevels = [
    { name: 'region', label: 'reg', col: 'reg_name' },
    { name: 'province', label: 'prv', col: 'prv_name' },
    { name: 'municipality', label: 'mun', col: 'mun_name' },
  ];

  for (const level of geoLevels) {
    console.log(`  ${level.name} level...`);
    const rows = await query(`
      SELECT LPAD(CAST(contest_code AS VARCHAR), 8, '0') as contest,
             ${level.col} as geo,
             candidate_name, party_code, SUM(total_votes) as votes
      FROM read_parquet('${esc(levelGlob(level.name))}', union_by_name=true)
      GROUP BY contest, ${level.col}, candidate_name, party_code
      ORDER BY contest, ${level.col}, votes DESC
    `.trim().replace(/\s+/g, ' '));

    const count = await groupAndLoadVoteShare(redis, rows, level.label, level.col);
    totalKeys += count;
    console.log(`  ${level.name}: ${count} keys`);
  }

  console.log(`  Loaded ${totalKeys} total vote share keys`);
  return totalKeys;
}

/** Group raw vote share rows by contest+geo and load into Redis. */
async function groupAndLoadVoteShare(
  redis: Redis,
  rows: Record<string, any>[],
  levelLabel: string,
  geoCol: string | null,
): Promise<number> {
  // Group rows by redis key
  const groups: Map<string, { name: string; party: string; votes: number; percentage: number }[]> = new Map();

  for (const r of rows) {
    const contest = String(r.contest);
    // The geo column is aliased as `geo` in the seed queries, so read the
    // alias — the original column name (e.g. `reg_name`) is absent from the
    // result rows.
    const geo = geoCol ? String(r['geo']) : null;
    const key = geo
      ? `analytics:votes:${contest}:${levelLabel}:${geo}`
      : `analytics:votes:${contest}:${levelLabel}`;

    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push({
      name: String(r.candidate_name),
      party: String(r.party_code || ''),
      votes: Number(r.votes),
      percentage: 0, // calculated below
    });
  }

  // Calculate percentages and load into Redis
  const pipeline = redis.pipeline();
  for (const [key, candidates] of groups) {
    const totalVotes = candidates.reduce((sum, c) => sum + c.votes, 0);
    for (const c of candidates) {
      c.percentage = totalVotes > 0 ? Math.round((c.votes / totalVotes) * 1000) / 10 : 0;
    }
    const contest = key.split(':')[2]; // analytics:votes:{contest}:...
    pipeline.set(key, JSON.stringify({ contest, contestName: '', totalVotes, candidates }));
  }
  if (groups.size > 0) await pipeline.exec();
  return groups.size;
}

async function seedUndervotes(redis: Redis): Promise<number> {
  console.log('Seeding undervotes (batch mode)...');

  const levels: { name: string; label: string; col: string | null }[] = [
    { name: 'national', label: 'nat', col: null },
    { name: 'region', label: 'reg', col: 'reg_name' },
    { name: 'province', label: 'prv', col: 'prv_name' },
    { name: 'municipality', label: 'mun', col: 'mun_name' },
  ];

  let totalKeys = 0;

  for (const level of levels) {
    console.log(`  ${level.name} level...`);

    const geoSelect = level.col ? `, ${level.col} as geo` : '';
    const geoGroup = level.col ? `, ${level.col}` : '';

    const rows = await query(`
      SELECT LPAD(CAST(contest_code AS VARCHAR), 8, '0') as contest${geoSelect},
             SUM(total_votes) as total_votes,
             MIN(total_under_votes) as total_under_votes,
             MIN(total_over_votes) as total_over_votes
      FROM read_parquet('${esc(levelGlob(level.name))}', union_by_name=true)
      GROUP BY LPAD(CAST(contest_code AS VARCHAR), 8, '0')${geoGroup}
    `.trim().replace(/\s+/g, ' '));

    const pipeline = redis.pipeline();
    let batchCount = 0;

    for (const r of rows) {
      const contest = String(r.contest);
      const geo = level.col ? String(r.geo) : null;
      const key = geo
        ? `analytics:undervotes:${contest}:${level.label}:${geo}`
        : `analytics:undervotes:${contest}:${level.label}`;

      const tv = Number(r.total_votes || 0);
      const tuv = Number(r.total_under_votes || 0);
      const tov = Number(r.total_over_votes || 0);

      pipeline.set(key, JSON.stringify({
        totalVotes: tv, totalUndervotes: tuv, totalOvervotes: tov,
        undervoteRate: tv > 0 ? Math.round((tuv / tv) * 1000) / 10 : 0,
        overvoteRate: tv > 0 ? Math.round((tov / tv) * 1000) / 10 : 0,
      }));
      batchCount++;
    }

    if (batchCount > 0) await pipeline.exec();
    totalKeys += batchCount;
    console.log(`  ${level.name}: ${batchCount} keys`);
  }

  console.log(`  Loaded ${totalKeys} total undervote keys`);
  return totalKeys;
}

// ── Helpers ─────────────────────────────────────────────────────────

function levelGlob(level: string): string {
  return `${PARQUET_BASE}/${level}/**/*.parquet`;
}

// ── Self-cleaning ───────────────────────────────────────────────────
//
// INVARIANT: the seeder's output must be a pure function of the Parquet
// input — swapping datasets (e.g. national → BARMM) must never leak keys
// from the previous dataset. The seed functions only OVERWRITE (HSET/SET),
// so stale keys/fields from the old dataset would survive every re-seed.
// We therefore delete this script's key families up front.
//
// Scoped DELs — never FLUSHDB — so unrelated keys in a shared Redis survive.
// SCAN (not KEYS) keeps iteration non-blocking on large production DBs.
//
// NOTE FOR MAINTAINERS: this file is vendored into the ETL image at build
// time (apps/etl/Dockerfile COPY → /seed/seed-redis.ts), so cloud seeding
// picks up this behavior on the next image build. Keep it ioredis-only.

const ANALYTICS_SCAN_FAMILIES = [
  'analytics:geo:*',
  'analytics:votes:*',
  'analytics:undervotes:*',
];

async function deletePreviousAnalyticsKeys(redis: Redis): Promise<number> {
  // analytics:contests is a HASH — stale fields survive HSET overwrites,
  // so drop the whole key and let seedContestList rebuild it.
  let deleted = await redis.del('analytics:contests');

  for (const pattern of ANALYTICS_SCAN_FAMILIES) {
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
      cursor = next;
      if (keys.length > 0) {
        deleted += await redis.del(...keys);
      }
    } while (cursor !== '0');
  }
  return deleted;
}

// ── Main ────────────────────────────────────────────────────────────

const PARSE_HISTORY_DDL = `
  CREATE TABLE IF NOT EXISTS parse_history (
    id              SERIAL PRIMARY KEY,
    filename        VARCHAR(500) NOT NULL,
    sha256_hash     VARCHAR(64) NOT NULL,
    csv_row_count   INTEGER,
    parsed_at       TIMESTAMPTZ DEFAULT NOW(),
    status          VARCHAR(20) NOT NULL DEFAULT 'SUCCESS',
    error_message   TEXT,
    etl_version     INTEGER
  )
`;

async function insertParseHistory(pgPool: Pool, version: number) {
  try {
    await pgPool.query(PARSE_HISTORY_DDL);

    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(CSV_PATH);
    let rowCount = 0;
    for await (const chunk of stream) {
      const buf = chunk as Buffer;
      hash.update(buf);
      for (let i = 0; i < buf.length; i++) {
        if (buf[i] === 10) rowCount++;
      }
    }
    const sha256 = hash.digest('hex');
    const csvRowCount = rowCount;

    const filename = path.basename(CSV_PATH);

    await pgPool.query(
      `INSERT INTO parse_history (filename, sha256_hash, csv_row_count, status, etl_version)
       VALUES ($1, $2, $3, 'SUCCESS', $4)`,
      [filename, sha256, csvRowCount, version],
    );

    console.log(`Parse history recorded: ${filename} (SHA-256: ${sha256}, rows: ${csvRowCount})`);
  } catch (err) {
    console.error('Failed to insert parse history:', err);
  }
}

async function main() {
  console.log('=== Analytics Redis Seed ===');
  console.log(`Parquet base: ${PARQUET_BASE}`);
  console.log(`Redis URL: ${REDIS_URL}`);

  const redis = new Redis(REDIS_URL!, { maxRetriesPerRequest: 3 });
  const pgPool = new Pool({
    host: process.env.PGHOST || 'localhost',
    database: process.env.PGDATABASE || 'pprcv_local',
    user: process.env.PGUSER || process.env.USER || process.env.USERNAME || 'postgres',
    password: process.env.PGPASSWORD,
  });

  try {
    const start = Date.now();

    const removed = await deletePreviousAnalyticsKeys(redis);
    console.log(`Cleared ${removed} keys from previous datasets before seeding.`);

    await seedContestList(redis);
    await seedGeographyStatus(redis, pgPool);
    await seedVoteShare(redis);
    await seedUndervotes(redis);

    const dbsize = await redis.dbsize();
    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`\nDone in ${elapsed}s! Redis DB has ${dbsize} keys.`);

    // Bump results cache version — invalidates all results cache keys atomically
    const newVersion = await redis.incr('results:version');
    console.log(`Results cache version bumped to ${newVersion}`);

    // Insert parse history record if CSV_PATH is provided. Done BEFORE the
    // publish below so push-triggered /api/last-updated fetches already see
    // this run's timestamp.
    if (CSV_PATH && fs.existsSync(CSV_PATH)) {
      await insertParseHistory(pgPool, newVersion);
    }

    // Notify connected SSE clients (EventsController) that results changed.
    // Awaited so the publish completes before quit() in the finally block.
    await redis.publish('results:changed', String(newVersion));
    console.log(`Published results:changed ${newVersion}`);
  } finally {
    await redis.quit();
    await pgPool.end();
    if (db) {
      db.closeSync();
    }
  }
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
