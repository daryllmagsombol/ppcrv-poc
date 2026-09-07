# Discrepancy Filter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Yes/No discrepancy filter to `/validate` backed by a persisted, trigger-refreshed `precinct_discrepancy_status` table, retiring the per-page live enrichment.

**Architecture:** `DiscrepancyStatusService` owns the comparison machinery (batched qr_parsed + batched DuckDB + matcher) and persists per-precinct any-record results. Triggers: upload-path upsert (`ScanService.upload`) and background chunked sweep on parquet signature change (`ParquetStatusService.onSignatureChange`). `GET /api/precincts` joins the table — filter and display are pure SQL; `PageEnrichmentService` is deleted.

**Tech Stack:** NestJS + pg, DuckDB CLI subprocess, Next.js/React, Jest.

**Spec:** `docs/superpowers/specs/2026-09-06-discrepancy-filter-design.md`

## Global Constraints

- Display semantics: scanned AND electronic AND row exists → `Yes`/`No` by `has_discrepancy`; no row or not scanned+electronic → `No Data`.
- Filter: `discrepancy=YES → d.has_discrepancy = true`, `NO → d.has_discrepancy = false` (AND-composed with all other filters).
- Any-record logic everywhere (reuse `findDiscrepancies` from `apps/api/src/modules/scan/discrepancy-matcher.ts`).
- `recomputeAll` and `updateForPrecinct` NEVER reject; recompute is background, single-flight, chunked (~100 compute / ~1000 clear), upsert per chunk (no big transaction).
- `scan_records.has_discrepancy` and the upload flow's stored per-record comparison remain untouched; the persistence call is additive and must not fail the upload.
- `ScanService` injects `DiscrepancyStatusService` with `@Optional()` so `new ScanService()` and `providers: [ScanService]` specs keep working.
- AGENTS.md style: `node:` prefix imports, `Number.parseInt`, readonly members, no nested ternaries in JSX, `@Optional()` from '@nestjs/common'.
- API tests from `apps/api`: `npx jest <pattern> --coverage=false`. Web: `pnpm --filter "./apps/web" lint` / `build`.
- Mock-only tests; `.unit.spec.ts` naming.

---

### Task 1: `DiscrepancyStatusService` + signature hook

**Files:**
- Modify: `apps/api/src/modules/precinct/parquet-status.service.ts`
- Create: `apps/api/src/modules/precinct/discrepancy-status.service.ts`
- Create: `apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`
- Modify: `apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts`
- Modify: `apps/api/src/modules/precinct/precinct.module.ts`

**Interfaces:**
- Produces: `DiscrepancyStatusService` with `onModuleInit()`, `recomputeAll(): Promise<void>`, `updateForPrecinct(precinctId: string, dbResults: ContestResult[] | null): Promise<void>` (never rejects). `ParquetStatusService.onSignatureChange(listener: () => void): void`.

- [ ] **Step 1: Add the hook to `ParquetStatusService`**

In `apps/api/src/modules/precinct/parquet-status.service.ts`:

1. Add a field after `private refreshPromise` (line 15):

```ts
  private signatureListeners: (() => void)[] = [];
```

2. Add the public registration method after `ensureFresh` (after line 61):

```ts
  onSignatureChange(listener: () => void): void {
    this.signatureListeners.push(listener);
  }
```

3. In `ensureFresh`'s `.then()` (lines 50-52), notify listeners after the signature is committed:

```ts
        .then(() => {
          this.lastSignature = signature;
          for (const listener of this.signatureListeners) {
            try {
              listener();
            } catch (err) {
              console.warn('signature listener failed:', (err as any)?.message || err);
            }
          }
        })
```

- [ ] **Step 2: Add a failing test for the hook**

In `apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts` add (inside the existing describe, after the retry test):

```ts
  it('notifies signature listeners after a successful refresh only', async () => {
    service = new ParquetStatusService();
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
```

- [ ] **Step 3: Run to verify the hook test fails, then passes**

Run (from `apps/api`): `npx jest parquet-status --coverage=false`
Expected after Step 1: PASS. (TDD order: run BEFORE Step 1 to see it fail — `listener` never called — then apply Steps 1 and re-run.)

- [ ] **Step 4: Write the failing `DiscrepancyStatusService` test**

Create `apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`:

```ts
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

function makeService(poolQuery: jest.Mock) {
  (Pool as unknown as jest.Mock).mockImplementation(() => ({ query: poolQuery }));
  const parquetStatus = { onSignatureChange: jest.fn() } as any;
  return new DiscrepancyStatusService(parquetStatus);
}

describe('DiscrepancyStatusService', () => {
  let poolQuery: jest.Mock;
  let client: { query: jest.Mock; release: jest.Mock };
  let service: DiscrepancyStatusService;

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

  it('updateForPrecinct upserts the any-record value vs the given parquet results', async () => {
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

  it('never rejects when the parquet query fails', async () => {
    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('boom');
    });
    await expect(service.updateForPrecinct('01010001', [
      { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] },
    ])).resolves.toBeUndefined();
  });
});
```

Note: `recomputeChunk` uses `pool.connect()` for upserts (same client pattern as `ParquetStatusService.refresh`) — the Pool mock must provide `connect: jest.fn().mockResolvedValue(client)` (add it to `makeService`'s Pool mock). Wire the mock so `poolQuery` handles the three sequential SELECTs (clear-list, electronic-list, qr fetch) via `mockResolvedValueOnce` chains as shown.

- [ ] **Step 5: Run to verify it fails**

Run (from `apps/api`): `npx jest discrepancy-status --coverage=false`
Expected: FAIL — module not found.

- [ ] **Step 6: Implement `DiscrepancyStatusService`**

Create `apps/api/src/modules/precinct/discrepancy-status.service.ts`:

```ts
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
   * per process; failures are logged and retried on the next trigger.
   */
  private scheduleRecompute(): void {
    if (this.recomputePromise) return;
    this.recomputePromise = this.recomputeAll()
      .catch(err => {
        console.warn('precinct_discrepancy_status recompute failed:', err?.message || err);
      })
      .finally(() => {
        this.recomputePromise = null;
      });
  }

  /**
   * Recompute the persisted discrepancy for every scanned precinct. Precincts
   * without parquet data have their rows cleared (No Data); scanned+electronic
   * precincts are recomputed in chunks with per-chunk upserts so unswept rows
   * keep their last-known value.
   */
  async recomputeAll(): Promise<void> {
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

  private async fetchQrResults(ids: string[]): Promise<Map<string, ContestResult[]>> {
    const result = await this.pool.query(
      `SELECT precinct_id, qr_parsed FROM scan_records
       WHERE precinct_id = ANY($1) AND qr_parsed IS NOT NULL`,
      [ids],
    );
    const map = new Map<string, ContestResult[]>();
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
```

- [ ] **Step 7: Register and export in the module**

`apps/api/src/modules/precinct/precinct.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';
import { ParquetStatusService } from './parquet-status.service';
import { PageEnrichmentService } from './page-enrichment.service';
import { DiscrepancyStatusService } from './discrepancy-status.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService, ParquetStatusService, PageEnrichmentService, DiscrepancyStatusService],
  exports: [DiscrepancyStatusService],
})
export class PrecinctModule {}
```

- [ ] **Step 8: Run tests and commit**

Run (from `apps/api`): `npx jest parquet-status discrepancy-status --coverage=false`
Expected: PASS (all suites).

```bash
git add apps/api/src/modules/precinct/discrepancy-status.service.ts apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts apps/api/src/modules/precinct/parquet-status.service.ts apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts apps/api/src/modules/precinct/precinct.module.ts
git commit -m "feat(api): persisted discrepancy status with chunked recompute on parquet change"
```

---

### Task 2: SQL filter + display; retire `PageEnrichmentService`

**Files:**
- Modify: `apps/api/src/modules/precinct/dto/precinct-query.dto.ts`
- Modify: `apps/api/src/modules/precinct/precinct.service.ts`
- Modify: `apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts`
- Modify: `apps/api/src/modules/precinct/__tests__/precinct-query.dto.spec.ts`
- Delete: `apps/api/src/modules/precinct/page-enrichment.service.ts`
- Delete: `apps/api/src/modules/precinct/__tests__/page-enrichment.service.unit.spec.ts`
- Modify: `apps/api/src/modules/precinct/precinct.module.ts`

**Interfaces:**
- Consumes: `precinct_discrepancy_status` table (Task 1).
- Produces: `PrecinctQueryDto.discrepancy?: 'YES' | 'NO'`; response rows gain SQL-computed `transmission_status` and `discrepancy`; `PrecinctService` no longer depends on `PageEnrichmentService`.

- [ ] **Step 1: Update the DTO + spec**

`dto/precinct-query.dto.ts` — add after the `validation_status` field:

```ts
  @IsOptional()
  @IsIn(['YES', 'NO'])
  discrepancy?: string;
```

`__tests__/precinct-query.dto.spec.ts` — add:

```ts
  it('should accept a valid discrepancy filter', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { discrepancy: 'YES' });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should reject an invalid discrepancy filter', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { discrepancy: 'MAYBE' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('discrepancy');
  });
```

- [ ] **Step 2: Update the failing service spec first**

`__tests__/precinct.service.spec.ts`:
1. Remove the `PageEnrichmentService` import and its mock provider entry.
2. Update `it('joins the parquet presence table and selects enrichment fields', ...)` expectations to the new SELECT fields and add:

```ts
    it('joins the discrepancy table and derives display values in SQL', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);

      const dataSql = mockQuery.mock.calls[1][0] as string;
      expect(dataSql).toContain('LEFT JOIN precinct_discrepancy_status d ON d.precinct_id = r.acm_id');
      expect(dataSql).toContain("THEN 'Yes' ELSE 'No' END");
      expect(dataSql).toContain("ELSE 'No Data' END AS discrepancy");
      expect(dataSql).toContain("THEN 'Complete' ELSE 'No Data' END AS transmission_status");
    });

    it('applies the discrepancy filter in SQL', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ discrepancy: 'YES' } as any);
      expect(mockQuery.mock.calls[0][0] as string).toContain('d.has_discrepancy = true');

      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));
      await service.queryPrecincts({ discrepancy: 'NO' } as any);
      expect(mockQuery.mock.calls[0][0] as string).toContain('d.has_discrepancy = false');
    });
```

3. The `it('returns paginated response with correct shape', ...)` test no longer passes rows through an identity enrich — delete the enrich mock usage; rows are returned as-is (adjust the mock data rows if they referenced enrichment fields).

- [ ] **Step 3: Run to verify failure**

Run (from `apps/api`): `npx jest precinct.service precinct-query.dto --coverage=false`
Expected: FAIL.

- [ ] **Step 4: Implement the service changes**

`precinct.service.ts` — full rewrite:

```ts
import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PrecinctQueryDto } from './dto/precinct-query.dto';
import { ParquetStatusService } from './parquet-status.service';

@Injectable()
export class PrecinctService {
  private readonly pool: Pool;

  constructor(private readonly parquetStatus: ParquetStatusService) {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
  }

  /**
   * Derived validation status expression from scan_records counts:
   * 0 scans → 'No', 1 scan → 'Partial', ≥2 scans → 'Yes'.
   */
  private readonly statusExpr = `
    CASE
      WHEN COALESCE(s.scan_count, 0) >= 2 THEN 'Yes'
      WHEN COALESCE(s.scan_count, 0) = 1 THEN 'Partial'
      ELSE 'No'
    END`;

  private readonly fromClause = `
    FROM ref_precincts r
    LEFT JOIN (
      SELECT precinct_id, COUNT(*) AS scan_count
      FROM scan_records
      GROUP BY precinct_id
    ) s ON s.precinct_id = r.acm_id
    LEFT JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id
    LEFT JOIN precinct_discrepancy_status d ON d.precinct_id = r.acm_id`;

  private readonly selectClause = `
    SELECT r.*,
      COALESCE(s.scan_count, 0) AS scan_count,
      COALESCE(p.has_electronic, false) AS has_electronic,
      CASE WHEN COALESCE(p.has_electronic, false) = true THEN 'Complete' ELSE 'No Data' END AS transmission_status,
      CASE
        WHEN (COALESCE(s.scan_count, 0) > 0 AND COALESCE(p.has_electronic, false) = true) THEN
          CASE WHEN d.has_discrepancy = true THEN 'Yes'
               WHEN d.has_discrepancy = false THEN 'No'
               ELSE 'No Data' END
        ELSE 'No Data'
      END AS discrepancy,
      ${this.statusExpr} AS validation_status`;

  private statusConditions(statuses: string[]): string | null {
    const conds: string[] = [];
    for (const status of statuses) {
      if (status === 'NONE') conds.push('COALESCE(s.scan_count, 0) = 0');
      else if (status === 'PARTIAL') conds.push('COALESCE(s.scan_count, 0) = 1');
      else if (status === 'COMPLETE') conds.push('COALESCE(s.scan_count, 0) >= 2');
      else if (status === 'WITH_ELECTRONIC') conds.push('COALESCE(p.has_electronic, false) = true');
      else if (status === 'NO_ELECTRONIC') conds.push('COALESCE(p.has_electronic, false) = false');
      else if (status === 'NO_DATA') {
        conds.push('(COALESCE(s.scan_count, 0) = 0 AND COALESCE(p.has_electronic, false) = false)');
      }
    }
    return conds.length > 0 ? `(${conds.join(' OR ')})` : null;
  }

  async queryPrecincts(query: PrecinctQueryDto) {
    await this.parquetStatus.ensureFresh();

    const conditions: string[] = [];
    const params: any[] = [];
    let paramIdx = 1;

    if (query.reg) {
      conditions.push(`r.reg_name = $${paramIdx++}`);
      params.push(query.reg);
    }
    if (query.prv) {
      conditions.push(`r.prv_name = $${paramIdx++}`);
      params.push(query.prv);
    }
    if (query.mun) {
      conditions.push(`r.mun_name = $${paramIdx++}`);
      params.push(query.mun);
    }
    if (query.brgy) {
      conditions.push(`r.brgy_name = $${paramIdx++}`);
      params.push(query.brgy);
    }
    if (query.search) {
      conditions.push(`r.acm_id ILIKE '%' || $${paramIdx++} || '%'`);
      params.push(query.search);
    }
    if (query.validation_status && query.validation_status.length > 0) {
      const statusCondition = this.statusConditions(query.validation_status);
      if (statusCondition) conditions.push(statusCondition);
    }
    if (query.discrepancy === 'YES') {
      conditions.push('d.has_discrepancy = true');
    } else if (query.discrepancy === 'NO') {
      conditions.push('d.has_discrepancy = false');
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await this.pool.query(
      `SELECT COUNT(*) ${this.fromClause} ${where}`,
      params,
    );
    const total = Number.parseInt(countResult.rows[0].count, 10);

    const page = Number.parseInt(query.page || '1', 10);
    const limit = Number.parseInt(query.limit || '50', 10);
    const offset = (page - 1) * limit;

    const dataResult = await this.pool.query(
      `${this.selectClause}
       ${this.fromClause}
       ${where}
       ORDER BY r.acm_id ASC LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...params, limit, offset],
    );

    return {
      rows: dataResult.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}
```

- [ ] **Step 5: Retire `PageEnrichmentService`**

```bash
git rm apps/api/src/modules/precinct/page-enrichment.service.ts apps/api/src/modules/precinct/__tests__/page-enrichment.service.unit.spec.ts
```

Update `precinct.module.ts` (remove the PageEnrichmentService import + provider):

```ts
import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';
import { ParquetStatusService } from './parquet-status.service';
import { DiscrepancyStatusService } from './discrepancy-status.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService, ParquetStatusService, DiscrepancyStatusService],
  exports: [DiscrepancyStatusService],
})
export class PrecinctModule {}
```

- [ ] **Step 6: Run tests and commit**

Run (from `apps/api`): `npx jest precinct --coverage=false`
Expected: PASS (all suites).

```bash
git add apps/api/src/modules/precinct/
git commit -m "feat(api): SQL discrepancy filter and display from persisted status"
```

---

### Task 3: Upload-path persistence

**Files:**
- Modify: `apps/api/src/modules/scan/scan.service.ts` (constructor + `upload`)
- Modify: `apps/api/src/modules/scan/scan.module.ts`
- Modify: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`

**Interfaces:**
- Consumes: `DiscrepancyStatusService.updateForPrecinct` (Task 1).

- [ ] **Step 1: Wire the module import**

`apps/api/src/modules/scan/scan.module.ts`:

```ts
import { Module } from '@nestjs/common';
import { ScanService } from './scan.service';
import { ScanController } from './scan.controller';
import { PrecinctModule } from '../precinct/precinct.module';

@Module({
  imports: [PrecinctModule],
  controllers: [ScanController],
  providers: [ScanService],
  exports: [ScanService],
})
export class ScanModule {}
```

- [ ] **Step 2: Add the failing test**

In `scan.service.unit.spec.ts`, add a describe block (uses the file's existing `createService()`-style factory at line 23 — adapt to its actual helper):

```ts
  describe('upload discrepancy persistence', () => {
    it('calls updateForPrecinct with the compare results after insert', async () => {
      const mockQuery = jest.fn();
      mockQuery
        .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1, command: '', oid: 0, fields: [] })
        .mockResolvedValueOnce({ rows: [{ id: 42 }], rowCount: 1, command: '', oid: 0, fields: [] });
      (Pool as unknown as jest.Mock).mockImplementation(() => ({ query: mockQuery }));

      const updateForPrecinct = jest.fn().mockResolvedValue(undefined);
      const svc = new ScanService({ updateForPrecinct } as any);
      await svc.upload({
        precinct_id: '01010001',
        qr_parsed: [{ contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] }],
        db_results: [{ contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] }],
        has_discrepancy: true,
      } as any);

      expect(updateForPrecinct).toHaveBeenCalledWith('01010001', [
        { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [] },
      ]);
    });
  });
```

(If the file constructs via a shared helper that calls `new ScanService()`, either parameterize the helper to accept the optional dependency or construct directly in this test as shown.)

- [ ] **Step 3: Implement**

`scan.service.ts`:

1. Imports:

```ts
import { Injectable, OnModuleInit, ConflictException, NotFoundException, Optional } from '@nestjs/common';
import { DiscrepancyStatusService } from '../precinct/discrepancy-status.service';
```

2. Constructor — add the optional injection as the FIRST parameter (before the pool init body):

```ts
  constructor(
    @Optional() private readonly discrepancyStatus?: DiscrepancyStatusService,
  ) {
    this.pool = new Pool({ ...unchanged... });
    ...rest unchanged...
  }
```

3. In `upload()`, after the `newCount`/`newStatus` lines (line ~286) and before the `return`:

```ts
    if (this.discrepancyStatus) {
      await this.discrepancyStatus.updateForPrecinct(dto.precinct_id, dto.db_results ?? null);
    }
```

- [ ] **Step 4: Run tests and commit**

Run (from `apps/api`): `npx jest scan --coverage=false`
Expected: PASS (unit + DB-integration suites; the integration suites skip when no DB is reachable, and `@Optional()` keeps their `providers: [ScanService]` DI clean).

```bash
git add apps/api/src/modules/scan/scan.service.ts apps/api/src/modules/scan/scan.module.ts apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts
git commit -m "feat(api): persist per-precinct discrepancy on scan upload"
```

---

### Task 4: Frontend discrepancy filter row

**Files:**
- Modify: `apps/web/src/app/(main)/validate/page.tsx`

**Interfaces:**
- Consumes: `discrepancy` query param (Task 2).

- [ ] **Step 1: Parametrize `FilterButtonGroup`**

Replace the component's props interface and signature (currently `selected/onToggle/onClear` with hardcoded `STATUS_OPTIONS` and `aria-label="Validation Status"`):

```tsx
interface FilterButtonGroupProps {
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
  options: { value: string; label: string }[];
  ariaLabel: string;
}

function FilterButtonGroup({
  selected,
  onToggle,
  onClear,
  options,
  ariaLabel,
}: Readonly<FilterButtonGroupProps>) {
  const allActive = selected.length === 0;
  const activeClasses =
    'h-10 rounded-input border-2 border-primary bg-primary px-4 text-sm font-semibold text-surface';
  const inactiveClasses =
    'h-10 rounded-input border-[0.5px] border-border bg-surface px-4 text-sm font-medium text-body hover:bg-zebra';
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={ariaLabel}>
      <button
        type="button"
        aria-pressed={allActive}
        onClick={onClear}
        className={allActive ? activeClasses : inactiveClasses}
      >
        ALL
      </button>
      {options.map(option => {
        const active = selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(option.value)}
            className={active ? activeClasses : inactiveClasses}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
```

Update the existing status-group call site to pass `options={STATUS_OPTIONS}` and `ariaLabel="Validation Status"`.

- [ ] **Step 2: Add options, state, toggle, param, deps**

```tsx
const DISCREPANCY_OPTIONS = [
  { value: 'YES', label: 'YES' },
  { value: 'NO', label: 'NO' },
];
```

State (next to `statusFilters`):

```tsx
  const [discrepancyFilter, setDiscrepancyFilter] = useState('');
```

Toggle (next to `toggleStatusFilter`):

```tsx
  const toggleDiscrepancyFilter = (value: string) => {
    setDiscrepancyFilter(prev => (prev === value ? '' : value));
  };
```

`setPage(1)` effect deps and `fetchPrecincts` useCallback deps: add `discrepancyFilter` to both (replacing nothing).

Param (in `fetchPrecincts`, next to the `validation_status` line):

```tsx
      if (discrepancyFilter) params.set('discrepancy', discrepancyFilter);
```

- [ ] **Step 3: Render the row**

Inside the Validation Status section, after the existing status `FilterButtonGroup` div:

```tsx
            <div className="mt-4">
              <p className="mb-2 text-base font-semibold text-body">Discrepancy</p>
              <FilterButtonGroup
                selected={discrepancyFilter ? [discrepancyFilter] : []}
                onToggle={toggleDiscrepancyFilter}
                onClear={() => setDiscrepancyFilter('')}
                options={DISCREPANCY_OPTIONS}
                ariaLabel="Discrepancy"
              />
            </div>
```

- [ ] **Step 4: Verify and commit**

Run (from repo root): `pnpm --filter "./apps/web" lint && pnpm --filter "./apps/web" build`
Expected: lint clean; build succeeds (18 pages).

```bash
git add "apps/web/src/app/(main)/validate/page.tsx"
git commit -m "feat(web): add Yes/No discrepancy filter row to validate page"
```

---

### Task 5: Docs + changelog

**Files:**
- Modify: `docs/api.md`
- Modify: `docs/web.md`
- Create: `docs/changelog/2026-09-06-discrepancy-filter.md`

Content requirements (locate the existing sections by content, replace stale text):

**api.md** (PrecinctController section):
- Add `discrepancy?` (`YES`|`NO`) to the query params cell: filters on the persisted `precinct_discrepancy_status.has_discrepancy` (AND-composed with other filters).
- Replace the per-page live discrepancy bullet with: the `discrepancy` row value and the filter both read from `precinct_discrepancy_status (precinct_id, has_discrepancy, computed_at)`; absence = `No Data`. Values are refreshed on scan upload (immediate upsert via the compare results) and by a background chunked sweep triggered when the Parquet signature changes; unswept rows keep their last-known value. `PageEnrichmentService`-style per-page live DuckDB computation no longer runs on this endpoint.

**web.md** (§3.1 annotation + §4.2 row): add the `discrepancy` param and the second button row (ALL default / YES / NO, single-select) to the /validate page description.

**changelog** (`docs/changelog/2026-09-06-discrepancy-filter.md`):

```markdown
# 2026-09-06 — /validate discrepancy filter + persisted discrepancy status

- Added a Discrepancy filter row (ALL / YES / NO, single-select) to /validate,
  AND-composed with the existing filters.
- Discrepancy values moved from per-page live computation to the persisted
  `precinct_discrepancy_status` table (absence = No Data): refreshed
  immediately on scan upload and by a background chunked sweep when the
  Parquet data changes (last-known values retained for unswept precincts).
- `GET /api/precincts` gains `discrepancy=YES|NO`; the per-page DuckDB
  subprocess on this endpoint is gone (display is a SQL CASE).
- The detail page's live comparison is unchanged.
```

Commit: `git add docs/api.md docs/web.md docs/changelog/2026-09-06-discrepancy-filter.md && git commit -m "docs: document discrepancy filter and persisted discrepancy status"`

---

### Task 6: Full verification

- [ ] `cd apps/api && npx jest --coverage` → all suites pass; line coverage ≥ 80%.
- [ ] `pnpm --filter "./apps/web" lint && pnpm --filter "./apps/web" build` → clean.
- [ ] `pnpm --filter "@pprcv/api" build` → Nest build succeeds.
- [ ] Commit any fixes if needed.
