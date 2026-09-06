# /validate Status Filters + Scan/Transmission/Discrepancy Columns — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the /validate Validation Status dropdown with a multi-select button group (6 statuses, union semantics), rename the Status column to "Scan Status" (None/Partial/Complete), and add "Transmission Status" and "Discrepancy" columns backed by a lazily-refreshed Parquet presence table and live DuckDB comparison.

**Architecture:** `ParquetStatusService` maintains `precinct_parquet_status(precinct_id, has_electronic)` in Postgres, refreshed once per Parquet publish via one DuckDB `DISTINCT` query. `PrecinctService` LEFT JOINs that table so all six status filters and pagination stay pure SQL. `PageEnrichmentService` enriches each page (≤50 rows) with `transmission_status` and a live `discrepancy` value by comparing `scan_records.qr_parsed` against batched Parquet results using the discrepancy matcher extracted from `ScanService`. The frontend swaps the dropdown for a toggle-button group and adds the new columns.

**Tech Stack:** NestJS + `pg`, DuckDB CLI (subprocess), Parquet files, Next.js/React (no web test framework), Jest + ts-jest for API.

**Spec:** `docs/superpowers/specs/2026-09-06-validate-page-status-filters-design.md`

## Global Constraints

- API codes for scan status stay `'No' | 'Partial' | 'Yes'`; only display labels change (`'Not validated' → 'None'`, `'Partial' → 'Partial'`, `'Validated' → 'Complete'`).
- Filter values are `NONE | PARTIAL | COMPLETE | WITH_ELECTRONIC | NO_ELECTRONIC | NO_DATA`; multiple values are comma-joined in one `validation_status` query param and OR'd in SQL.
- `scan_records.has_discrepancy` and the upload-time comparison flow must NOT be touched.
- Discrepancy display logic: `'Yes'` if ANY scan record vs Parquet has a discrepancy; `'No'` if scanned + electronic with none; `'No Data'` otherwise (incl. DuckDB failure).
- AGENTS.md code style: `Number.parseInt()` not global `parseInt`; `node:` prefix for builtin imports; no comments unless required; class members assigned only in constructor are `readonly`.
- Tests: mock-based, in `__tests__/` adjacent to source, must run without Postgres/DuckDB (`*.unit.spec.ts` naming for mock-only).
- Run API tests from `apps/api` (jest `rootDir: src`): `npx jest <pattern> --coverage=false`.
- Web verification: `pnpm --filter @ppcrv/web lint` and `pnpm --filter @ppcrv/web build` from repo root.
- Never read `~/.aws/credentials` or `~/.aws/config`.

---

### Task 1: Extract discrepancy matcher into a shared pure module

**Files:**
- Create: `apps/api/src/modules/scan/discrepancy-matcher.ts`
- Modify: `apps/api/src/modules/scan/scan.service.ts` (delete lines 677–856, add import + delegate)
- Test: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts` (existing — must keep passing unchanged)

**Interfaces:**
- Produces: `export function findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[]` from `apps/api/src/modules/scan/discrepancy-matcher.ts` — consumed by Task 5's `PageEnrichmentService`.
- `ScanService` keeps a private `findDiscrepancies` delegate so `scan.service.unit.spec.ts` `(svc as any).findDiscrepancies(...)` calls keep passing.

- [ ] **Step 1: Create `discrepancy-matcher.ts` with the matching logic moved verbatim from `scan.service.ts`**

Create `apps/api/src/modules/scan/discrepancy-matcher.ts` with exactly this content (the function bodies are copied unchanged from `scan.service.ts:689-855`; only `this.` references become plain calls since they were all private methods on the same class):

```ts
import { CandidateVote, ContestResult, Discrepancy } from './interfaces';

export function findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
  return [...findQrToDbDiscrepancies(qr, db), ...findDbToQrDiscrepancies(db, qr)];
}

function findQrToDbDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrContest of qr) {
    // Skip RAW entries — they're unparsed text, not structured vote data
    if (qrContest.contest_code === 'RAW') continue;
    const dbContest = db.find(c => c.contest_code === qrContest.contest_code);
    if (dbContest) {
      discrepancies.push(...findQrContestDiscrepancies(qrContest, dbContest));
    } else {
      // QR contest not found in DB at all → flag every candidate
      discrepancies.push(...findQrContestMissingInDb(qrContest));
    }
  }
  return discrepancies;
}

function findQrContestMissingInDb(qrContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrCandidate of qrContest.candidates) {
    if (qrCandidate.candidate === 'Unparsed QR Data') continue;
    // Zero-vs-zero agreement: absent from DB but votes already match at 0
    if (qrCandidate.votes === 0) continue;
    discrepancies.push(flagQrCandidateDiscrepancy(qrContest, qrCandidate));
  }
  return discrepancies;
}

function findQrContestDiscrepancies(qrContest: ContestResult, dbContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrCandidate of qrContest.candidates) {
    if (qrCandidate.candidate === 'Unparsed QR Data') continue;
    const dbCandidate = matchDbCandidate(dbContest.candidates, qrCandidate);
    if (!dbCandidate) {
      // Zero-vs-zero agreement: absent from DB but votes already match at 0
      if (qrCandidate.votes === 0) continue;
      // QR candidate missing from DB → flag with db_votes: 0
      discrepancies.push(flagQrCandidateDiscrepancy(qrContest, qrCandidate));
    } else if (dbCandidate.votes !== qrCandidate.votes) {
      discrepancies.push(flagVoteMismatch(qrContest, qrCandidate, dbCandidate));
    }
  }
  return discrepancies;
}

function findDbToQrDiscrepancies(db: ContestResult[], qr: ContestResult[]): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const dbContest of db) {
    const qrContest = qr.find(c => c.contest_code === dbContest.contest_code);
    if (qrContest) {
      discrepancies.push(...findDbContestDiscrepancies(dbContest, qrContest));
    } else {
      // DB contest not found in QR → flag only non-zero candidates
      discrepancies.push(...findDbContestMissingInQr(dbContest));
    }
  }
  return discrepancies;
}

function findDbContestMissingInQr(dbContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const dbCandidate of dbContest.candidates) {
    if (dbCandidate.votes === 0) continue;
    discrepancies.push(flagDbCandidateDiscrepancy(dbContest, dbCandidate));
  }
  return discrepancies;
}

function findDbContestDiscrepancies(dbContest: ContestResult, qrContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (let idx = 0; idx < dbContest.candidates.length; idx++) {
    const dbCandidate = dbContest.candidates[idx];
    if (dbCandidate.candidate === 'Unparsed QR Data') continue;
    const qrCandidate = matchQrCandidate(qrContest.candidates, dbCandidate, idx);
    if (!qrCandidate) {
      // Zero-vs-zero agreement: absent from QR but votes already match at 0
      if (dbCandidate.votes === 0) continue;
      // DB candidate missing from QR → flag with qr_votes: 0
      discrepancies.push(flagDbCandidateDiscrepancy(dbContest, dbCandidate));
    }
  }
  return discrepancies;
}

/**
 * Find a DB candidate matching a QR candidate. Tries name match first,
 * then falls back to position-based matching when the QR candidate has
 * a stored position number.
 */
function matchDbCandidate(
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
function matchQrCandidate(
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

function flagQrCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
  return {
    contest_code: contest.contest_code,
    contest_name: contest.contest_name,
    candidate: candidate.candidate,
    qr_votes: candidate.votes,
    db_votes: 0,
  };
}

function flagDbCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
  return {
    contest_code: contest.contest_code,
    contest_name: contest.contest_name,
    candidate: candidate.candidate,
    qr_votes: 0,
    db_votes: candidate.votes,
  };
}

function flagVoteMismatch(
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
```

- [ ] **Step 2: Replace the private methods in `scan.service.ts` with a delegate**

In `apps/api/src/modules/scan/scan.service.ts`:

1. Add to the imports (after the interfaces import, line 10):

```ts
import { findDiscrepancies as matchDiscrepancies } from './discrepancy-matcher';
```

2. Replace the entire block from `private findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {` (line 677) through the end of `findDbContestDiscrepancies` (line 855 — everything between the `compare`/`resolveQrPositions` methods and the class-closing `}` at line 856) with:

```ts
  private findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
    return matchDiscrepancies(qr, db);
  }
```

(The class-closing `}` at line 856 stays as-is — do not add a second one.)

- [ ] **Step 3: Run the scan test suites to verify nothing broke**

Run (from `apps/api`): `npx jest scan --coverage=false`
Expected: all suites PASS, including `scan.service.unit.spec.ts` `describe('findDiscrepancies')` (it calls `(svc as any).findDiscrepancies(...)` which now delegates).

- [ ] **Step 4: Commit**

```bash
git add apps/api/src/modules/scan/discrepancy-matcher.ts apps/api/src/modules/scan/scan.service.ts
git commit -m "refactor(scan): extract pure discrepancy matcher for reuse"
```

---

### Task 2: Multi-value `validation_status` in the DTO

**Files:**
- Modify: `apps/api/src/modules/precinct/dto/precinct-query.dto.ts`
- Test: `apps/api/src/modules/precinct/__tests__/precinct-query.dto.spec.ts`

**Interfaces:**
- Produces: `PrecinctQueryDto.validation_status?: string[]` and `export const VALIDATION_STATUSES: readonly string[]` — consumed by Task 4's `PrecinctService`.

- [ ] **Step 1: Update the DTO spec first (failing tests)**

Replace the two tests that reference the old single-value contract in `apps/api/src/modules/precinct/__tests__/precinct-query.dto.spec.ts`:

1. In `it('should accept valid optional fields', ...)` change `validation_status: 'Yes'` to `validation_status: 'NONE,PARTIAL'`.
2. Replace `it('should reject invalid validation_status', ...)` with:

```ts
  it('should accept a comma-separated multi-select', async () => {
    const dto = plainToInstance(PrecinctQueryDto, {
      validation_status: 'NONE, WITH_ELECTRONIC ,NO_DATA',
    });
    expect(dto.validation_status).toEqual(['NONE', 'WITH_ELECTRONIC', 'NO_DATA']);
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(0);
  });

  it('should reject invalid validation_status', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { validation_status: 'Invalid' });
    const errors = await validate(dto as object);
    expect(errors).toHaveLength(1);
    expect(errors[0].property).toBe('validation_status');
  });

  it('should reject a list containing an invalid value', async () => {
    const dto = plainToInstance(PrecinctQueryDto, { validation_status: 'NONE,BOGUS' });
    const errors = await validate(dto as object);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].property).toBe('validation_status');
  });
```

- [ ] **Step 2: Run the DTO spec to verify it fails**

Run (from `apps/api`): `npx jest precinct-query.dto --coverage=false`
Expected: FAIL — `dto.validation_status` is still the string `'NONE, WITH_ELECTRONIC ,NO_DATA'` (no Transform yet) so the multi-select test fails.

- [ ] **Step 3: Implement the multi-value DTO**

Rewrite `apps/api/src/modules/precinct/dto/precinct-query.dto.ts`:

```ts
import { IsOptional, IsString, IsIn, Matches } from 'class-validator';
import { Transform } from 'class-transformer';

export const VALIDATION_STATUSES = [
  'NONE',
  'PARTIAL',
  'COMPLETE',
  'WITH_ELECTRONIC',
  'NO_ELECTRONIC',
  'NO_DATA',
] as const;

export class PrecinctQueryDto {
  @IsOptional()
  @IsString()
  reg?: string;

  @IsOptional()
  @IsString()
  prv?: string;

  @IsOptional()
  @IsString()
  mun?: string;

  @IsOptional()
  @IsString()
  brgy?: string;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string'
      ? value
          .split(',')
          .map(v => v.trim())
          .filter(v => v.length > 0)
      : value,
  )
  @IsIn(VALIDATION_STATUSES, { each: true })
  validation_status?: string[];

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'page must be a numeric string' })
  page?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d+$/, { message: 'limit must be a numeric string' })
  limit?: string;
}
```

- [ ] **Step 4: Run the DTO spec to verify it passes**

Run (from `apps/api`): `npx jest precinct-query.dto --coverage=false`
Expected: PASS (all tests).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/precinct/dto/precinct-query.dto.ts apps/api/src/modules/precinct/__tests__/precinct-query.dto.spec.ts
git commit -m "feat(api): accept comma-separated multi-value validation_status filter"
```

---

### Task 3: `ParquetStatusService` — lazy-refreshed Parquet presence table

**Files:**
- Create: `apps/api/src/modules/precinct/parquet-status.service.ts`
- Create: `apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts`
- Modify: `apps/api/src/modules/precinct/precinct.module.ts`

**Interfaces:**
- Produces: `ParquetStatusService` with `onModuleInit(): Promise<void>` (creates the table) and `ensureFresh(): Promise<void>` (never rejects). Consumed by Task 4's `PrecinctService` and registered in `PrecinctModule`.

- [ ] **Step 1: Write the failing unit test**

Create `apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts`:

```ts
import { ParquetStatusService } from '../parquet-status.service';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';

jest.mock('pg', () => ({ Pool: jest.fn() }));
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

function mockQueryResult(rows: any[]) {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

describe('ParquetStatusService', () => {
  let service: ParquetStatusService;
  let mockQuery: jest.Mock;
  let mockClient: { query: jest.Mock; release: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    mockClient = {
      query: jest.fn().mockResolvedValue(mockQueryResult([])),
      release: jest.fn(),
    };
    mockQuery = jest.fn().mockResolvedValue(mockQueryResult([]));
    (Pool as unknown as jest.Mock).mockImplementation(() => ({
      query: mockQuery,
      connect: jest.fn().mockResolvedValue(mockClient),
    }));
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([{ precinct_code: '01010001' }, { precinct_code: '02020002' }]),
    );
    jest.spyOn(fs, 'statSync').mockReturnValue({ mtimeMs: 111 } as any);
  });

  it('creates the table on module init', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    expect(mockQuery.mock.calls.some(c => String(c[0]).includes('CREATE TABLE IF NOT EXISTS precinct_parquet_status'))).toBe(true);
  });

  it('refreshes the table on first ensureFresh via one DuckDB query and a transaction', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    mockClient.query.mockClear();
    await service.ensureFresh();

    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [cmd, args] = (execFileSync as jest.Mock).mock.calls[0] as any[];
    expect(cmd).toBe('duckdb');
    expect(String(args[0])).toBe('-json');
    expect(mockClient.query).toHaveBeenCalledWith('BEGIN');
    expect(mockClient.query).toHaveBeenCalledWith('COMMIT');
    expect(mockClient.query).toHaveBeenCalledWith(
      expect.stringContaining('UNNEST($1::text[])'),
      expect.arrayContaining([['01010001', '02020002']]),
    );
  });

  it('skips the DuckDB query when the parquet signature is unchanged', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    await service.ensureFresh();
    const callsAfterFirst = (execFileSync as jest.Mock).mock.calls.length;
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBe(callsAfterFirst);
  });

  it('refreshes again when the parquet directory mtime changes', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    await service.ensureFresh();
    const callsAfterFirst = (execFileSync as jest.Mock).mock.calls.length;
    (fs.statSync as jest.Mock).mockReturnValue({ mtimeMs: 222 } as any);
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });

  it('does not throw when DuckDB fails and retries on the next call', async () => {
    service = new ParquetStatusService();
    await service.onModuleInit();
    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('duckdb missing');
    });
    await expect(service.ensureFresh()).resolves.toBeUndefined();
    (execFileSync as jest.Mock).mockImplementation(() => '[]');
    await service.ensureFresh();
    expect((execFileSync as jest.Mock).mock.calls.length).toBe(2);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run (from `apps/api`): `npx jest parquet-status --coverage=false`
Expected: FAIL — module `../parquet-status.service` not found.

- [ ] **Step 3: Implement `ParquetStatusService`**

Create `apps/api/src/modules/precinct/parquet-status.service.ts`:

```ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const INSERT_BATCH_SIZE = 1000;

@Injectable()
export class ParquetStatusService implements OnModuleInit {
  private readonly pool: Pool;
  private readonly parquetGlob: string;
  private readonly signaturePath: string;
  private lastSignature: string | null = null;
  private refreshPromise: Promise<void> | null = null;

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
    const base =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');
    this.signaturePath = path.join(base, 'precinct');
    this.parquetGlob = `${base}/precinct/**/*.parquet`;
  }

  async onModuleInit() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS precinct_parquet_status (
        precinct_id    TEXT PRIMARY KEY,
        has_electronic BOOLEAN NOT NULL
      )
    `);
  }

  /**
   * Make sure the presence table matches the current Parquet publish.
   * Never rejects: a failed refresh keeps the previous table contents and
   * is retried on the next call.
   */
  async ensureFresh(): Promise<void> {
    const signature = this.currentSignature();
    if (signature === null) return;
    if (this.lastSignature === signature) return;
    if (!this.refreshPromise) {
      this.refreshPromise = this.refresh()
        .then(() => {
          this.lastSignature = signature;
        })
        .catch(err => {
          console.warn('precinct_parquet_status refresh failed:', err?.message || err);
        })
        .finally(() => {
          this.refreshPromise = null;
        });
    }
    await this.refreshPromise;
  }

  private currentSignature(): string | null {
    try {
      const stat = fs.statSync(this.signaturePath);
      return `${stat.mtimeMs}`;
    } catch {
      return null;
    }
  }

  private async refresh(): Promise<void> {
    const sql = [
      `SELECT DISTINCT LPAD(CAST(precinct_code AS VARCHAR), 8, '0') AS precinct_code`,
      `FROM read_parquet('${this.parquetGlob}')`,
    ].join('\n');
    const output = execFileSync('duckdb', ['-json'], {
      input: sql,
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const codes: string[] = (JSON.parse(output) as any[]).map(r => String(r.precinct_code));

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM precinct_parquet_status');
      for (let i = 0; i < codes.length; i += INSERT_BATCH_SIZE) {
        const chunk = codes.slice(i, i + INSERT_BATCH_SIZE);
        await client.query(
          `INSERT INTO precinct_parquet_status (precinct_id, has_electronic)
           SELECT x, true FROM UNNEST($1::text[]) AS t(x)`,
          [chunk],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
```

- [ ] **Step 4: Register the provider in `precinct.module.ts`**

```ts
import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';
import { ParquetStatusService } from './parquet-status.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService, ParquetStatusService],
})
export class PrecinctModule {}
```

- [ ] **Step 5: Run the test to verify it passes**

Run (from `apps/api`): `npx jest parquet-status --coverage=false`
Expected: PASS (all 5 tests). Note: the `statSync` default mock makes `currentSignature()` return `'111'` even before `ensureFresh`, which is fine.

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/precinct/parquet-status.service.ts apps/api/src/modules/precinct/__tests__/parquet-status.service.unit.spec.ts apps/api/src/modules/precinct/precinct.module.ts
git commit -m "feat(api): add lazy-refreshed precinct_parquet_status presence table"
```

---

### Task 4: Multi-status SQL filter + presence join in `PrecinctService`

**Files:**
- Modify: `apps/api/src/modules/precinct/precinct.service.ts`
- Modify: `apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts`

**Interfaces:**
- Consumes: `ParquetStatusService.ensureFresh()` (Task 3), `VALIDATION_STATUSES` semantics (Task 2). This task does NOT touch enrichment — `PageEnrichmentService` is injected in Task 5.
- Produces: rows containing `scan_count: number`, `has_electronic: boolean`, `validation_status: 'No'|'Partial'|'Yes'`.

- [ ] **Step 1: Update the failing tests first**

In `apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts`:

1. Add imports at the top:

```ts
import { ParquetStatusService } from '../parquet-status.service';
```

2. In `describe('PrecinctService', ...)`, declare a mock above `beforeEach` and change the testing module to provide it:

```ts
  let ensureFreshMock: jest.Mock;
```

```ts
    ensureFreshMock = jest.fn().mockResolvedValue(undefined);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PrecinctService,
        { provide: ParquetStatusService, useValue: { ensureFresh: ensureFreshMock } },
      ],
    }).compile();
```

3. Update the three single-value tests (`validation_status = No/Partial/Yes`) to the new codes and add multi-select + join tests:

```ts
    it('applies validation_status = NONE via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['NONE'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 0');
    });

    it('applies validation_status = PARTIAL via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['PARTIAL'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) = 1');
    });

    it('applies validation_status = COMPLETE via derived scan count', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['COMPLETE'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(s.scan_count, 0) >= 2');
    });

    it('applies electronic-data statuses against the presence table', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({ validation_status: ['WITH_ELECTRONIC', 'NO_ELECTRONIC', 'NO_DATA'] } as any);

      const sql = mockQuery.mock.calls[0][0] as string;
      expect(sql).toContain('COALESCE(p.has_electronic, false) = true');
      expect(sql).toContain('COALESCE(p.has_electronic, false) = false');
      expect(sql).toContain('(COALESCE(s.scan_count, 0) = 0 AND COALESCE(p.has_electronic, false) = false)');
      expect(sql).toContain(' OR ');
    });

    it('joins the parquet presence table and selects enrichment fields', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);

      const dataSql = mockQuery.mock.calls[1][0] as string;
      expect(dataSql).toContain('LEFT JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id');
      expect(dataSql).toContain('COALESCE(s.scan_count, 0) AS scan_count');
      expect(dataSql).toContain('COALESCE(p.has_electronic, false) AS has_electronic');
      expect(dataSql).toContain('AS validation_status');
    });

    it('refreshes the parquet presence table before querying', async () => {
      mockQuery
        .mockResolvedValueOnce(mockQueryResult([{ count: '0' }]))
        .mockResolvedValueOnce(mockQueryResult([]));

      await service.queryPrecincts({} as any);
      expect(ensureFreshMock).toHaveBeenCalled();
    });
```

4. The old test names `applies validation_status = No/Partial/Yes via derived scan count` are replaced by the first three tests above — delete the originals.

- [ ] **Step 2: Run the tests to verify they fail**

Run (from `apps/api`): `npx jest precinct.service --coverage=false`
Expected: FAIL — the service still expects a string `validation_status` and has no `precinct_parquet_status` join.

- [ ] **Step 3: Implement the SQL changes**

Rewrite `apps/api/src/modules/precinct/precinct.service.ts`:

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
    LEFT JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id`;

  private readonly selectClause = `
    SELECT r.*,
      COALESCE(s.scan_count, 0) AS scan_count,
      COALESCE(p.has_electronic, false) AS has_electronic,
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

- [ ] **Step 4: Run the precinct service tests to verify they pass**

Run (from `apps/api`): `npx jest precinct.service --coverage=false`
Expected: PASS (all tests, including the pre-existing geo/search/pagination tests which are unaffected).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/precinct/precinct.service.ts apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts
git commit -m "feat(api): multi-select validation status SQL with parquet presence join"
```

---

### Task 5: `PageEnrichmentService` — transmission status + live discrepancy

**Files:**
- Create: `apps/api/src/modules/precinct/page-enrichment.service.ts`
- Create: `apps/api/src/modules/precinct/__tests__/page-enrichment.service.unit.spec.ts`
- Modify: `apps/api/src/modules/precinct/precinct.service.ts` (inject + call `enrich`)
- Modify: `apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts` (mock provider)
- Modify: `apps/api/src/modules/precinct/precinct.module.ts` (provider)

**Interfaces:**
- Consumes: `findDiscrepancies(qr, db)` from `apps/api/src/modules/scan/discrepancy-matcher.ts` (Task 1); row fields `scan_count`/`has_electronic` from Task 4.
- Produces: `PageEnrichmentService.enrich(rows: any[]): Promise<any[]>` — mutates each row to add `transmission_status: 'Complete'|'No Data'` and `discrepancy: 'Yes'|'No'|'No Data'`.

- [ ] **Step 1: Write the failing unit test**

Create `apps/api/src/modules/precinct/__tests__/page-enrichment.service.unit.spec.ts`:

```ts
import { PageEnrichmentService } from '../page-enrichment.service';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';

jest.mock('pg', () => ({ Pool: jest.fn() }));
jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

function mockQueryResult(rows: any[]) {
  return { rows, rowCount: rows.length, command: '', oid: 0, fields: [] };
}

function row(overrides: Partial<Record<string, any>> = {}) {
  return {
    acm_id: '01010001',
    scan_count: 2,
    has_electronic: true,
    ...overrides,
  };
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

describe('PageEnrichmentService', () => {
  let service: PageEnrichmentService;
  let mockQuery: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockQuery = jest.fn().mockResolvedValue(mockQueryResult([]));
    (Pool as unknown as jest.Mock).mockImplementation(() => ({ query: mockQuery }));
  });

  it('returns rows unchanged when the page is empty', async () => {
    service = new PageEnrichmentService();
    const result = await service.enrich([]);
    expect(result).toEqual([]);
  });

  it('marks No Data / No Data for precincts without scans or electronic data', async () => {
    service = new PageEnrichmentService();
    const rows = [
      row({ acm_id: 'A', scan_count: 0, has_electronic: false }),
      row({ acm_id: 'B', scan_count: 1, has_electronic: false }),
      row({ acm_id: 'C', scan_count: 0, has_electronic: true }),
    ];
    const result = await service.enrich(rows);
    expect(result.map(r => r.transmission_status)).toEqual(['No Data', 'No Data', 'Complete']);
    expect(result.map(r => r.discrepancy)).toEqual(['No Data', 'No Data', 'No Data']);
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it('flags Yes when any scan record disagrees with parquet results', async () => {
    mockQuery.mockResolvedValue(
      mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]),
    );
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([duckdbRow('01010001', 'Candidate A', 7)]),
    );
    service = new PageEnrichmentService();
    const result = await service.enrich([row()]);
    expect(result[0].discrepancy).toBe('Yes');
    expect(result[0].transmission_status).toBe('Complete');
  });

  it('flags No when all scan records agree with parquet results', async () => {
    mockQuery.mockResolvedValue(
      mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]),
    );
    (execFileSync as jest.Mock).mockReturnValue(
      JSON.stringify([duckdbRow('01010001', 'Candidate A', 5)]),
    );
    service = new PageEnrichmentService();
    const result = await service.enrich([row()]);
    expect(result[0].discrepancy).toBe('No');
  });

  it('degrades to No Data when the DuckDB query fails', async () => {
    mockQuery.mockResolvedValue(
      mockQueryResult([
        { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
      ]),
    );
    (execFileSync as jest.Mock).mockImplementation(() => {
      throw new Error('boom');
    });
    service = new PageEnrichmentService();
    const result = await service.enrich([row()]);
    expect(result[0].discrepancy).toBe('No Data');
  });

  it('skips DuckDB when no scanned precinct has electronic data', async () => {
    service = new PageEnrichmentService();
    await service.enrich([row({ scan_count: 2, has_electronic: false })]);
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run (from `apps/api`): `npx jest page-enrichment --coverage=false`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `PageEnrichmentService`**

Create `apps/api/src/modules/precinct/page-enrichment.service.ts`:

```ts
import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

import { ContestResult } from '../scan/interfaces';
import { findDiscrepancies } from '../scan/discrepancy-matcher';
import { CATEGORY_MAP } from '../results/category-map';

@Injectable()
export class PageEnrichmentService {
  private readonly pool: Pool;
  private readonly parquetGlob: string;
  private readonly contestNames: Record<string, string> = {};

  constructor() {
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

  /**
   * Add transmission_status and a live discrepancy value to each row of the
   * current page. Any-record logic: if ANY scan record disagrees with the
   * current Parquet results → 'Yes'; scanned + electronic with full
   * agreement → 'No'; otherwise (no scans, no Parquet, or query failure)
   * → 'No Data'. Never rejects.
   */
  async enrich(rows: any[]): Promise<any[]> {
    if (rows.length === 0) return rows;

    for (const row of rows) {
      const scanned = Number(row.scan_count ?? 0) > 0;
      const electronic = row.has_electronic === true;
      row.transmission_status = electronic ? 'Complete' : 'No Data';
      row.discrepancy = scanned && electronic ? null : 'No Data';
    }

    const eligible = rows.filter(
      row => Number(row.scan_count ?? 0) > 0 && row.has_electronic === true,
    );
    if (eligible.length === 0) return rows;

    try {
      const ids = eligible.map(row => String(row.acm_id));
      const [qrByPrecinct, dbByPrecinct] = await Promise.all([
        this.fetchQrResults(ids),
        this.fetchParquetResults(ids),
      ]);
      for (const row of eligible) {
        const id = String(row.acm_id);
        const qrRecords = qrByPrecinct.get(id) || [];
        const dbResults = dbByPrecinct.get(id) || [];
        let hasDiscrepancy = false;
        for (const qr of qrRecords) {
          if (findDiscrepancies(qr, dbResults).length > 0) {
            hasDiscrepancy = true;
            break;
          }
        }
        row.discrepancy = hasDiscrepancy ? 'Yes' : 'No';
      }
    } catch (err) {
      console.warn('Discrepancy enrichment failed:', (err as any)?.message || err);
    }
    return rows;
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

- [ ] **Step 4: Wire into `PrecinctService`**

In `apps/api/src/modules/precinct/precinct.service.ts`:

1. Add import:

```ts
import { PageEnrichmentService } from './page-enrichment.service';
```

2. Change the constructor to inject both services:

```ts
  constructor(
    private readonly parquetStatus: ParquetStatusService,
    private readonly pageEnrichment: PageEnrichmentService,
  ) {
```

3. In `queryPrecincts`, replace the `return {` block so rows are enriched:

```ts
    const rows = await this.pageEnrichment.enrich(dataResult.rows);

    return {
      rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
```

- [ ] **Step 5: Update `precinct.service.spec.ts` provider list and the shape test**

1. Add import:

```ts
import { PageEnrichmentService } from '../page-enrichment.service';
```

2. In `beforeEach`, add to the providers array:

```ts
        { provide: PageEnrichmentService, useValue: { enrich: jest.fn(rows => Promise.resolve(rows)) } },
```

3. In `it('returns paginated response with correct shape', ...)`, the mock `dataRows` now pass through the identity `enrich` mock, so the expected shape is unchanged — verify it still passes as-is.

- [ ] **Step 6: Register the provider in `precinct.module.ts`**

```ts
import { Module } from '@nestjs/common';
import { PrecinctController } from './precinct.controller';
import { PrecinctService } from './precinct.service';
import { ParquetStatusService } from './parquet-status.service';
import { PageEnrichmentService } from './page-enrichment.service';

@Module({
  controllers: [PrecinctController],
  providers: [PrecinctService, ParquetStatusService, PageEnrichmentService],
})
export class PrecinctModule {}
```

- [ ] **Step 7: Run all API precinct + scan tests**

Run (from `apps/api`): `npx jest precinct scan --coverage=false`
Expected: PASS (all suites, including controller and DTO specs).

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/modules/precinct/page-enrichment.service.ts apps/api/src/modules/precinct/__tests__/page-enrichment.service.unit.spec.ts apps/api/src/modules/precinct/precinct.service.ts apps/api/src/modules/precinct/__tests__/precinct.service.spec.ts apps/api/src/modules/precinct/precinct.module.ts
git commit -m "feat(api): enrich precinct page with transmission status and live discrepancy"
```

---

### Task 6: Frontend — multi-select button group

**Files:**
- Modify: `apps/web/src/app/(main)/validate/page.tsx`

**Interfaces:**
- Consumes: `validation_status` as comma-separated `string[]` (Task 2).
- Produces: `statusFilters: string[]` state; `FilterButtonGroup` component; `STATUS_OPTIONS` constant.

- [ ] **Step 1: Add the option list and `FilterButtonGroup` component**

In `apps/web/src/app/(main)/validate/page.tsx`, add after the `FilterInput` component (after line 223):

```tsx
/* ------------------------------------------------------------------ */
/* Multi-select status buttons — union filter, ALL when empty           */
/* ------------------------------------------------------------------ */

const STATUS_OPTIONS = [
  { value: 'PARTIAL', label: 'PARTIAL SCANNED' },
  { value: 'COMPLETE', label: 'COMPLETE SCANNED' },
  { value: 'WITH_ELECTRONIC', label: 'WITH ELECTRONIC DATA' },
  { value: 'NO_ELECTRONIC', label: 'NO ELECTRONIC DATA' },
  { value: 'NO_DATA', label: 'NO DATA' },
];

interface FilterButtonGroupProps {
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
}

function FilterButtonGroup({ selected, onToggle, onClear }: Readonly<FilterButtonGroupProps>) {
  const allActive = selected.length === 0;
  const activeClasses =
    'h-10 rounded-input border-2 border-primary bg-primary px-4 text-sm font-semibold text-surface';
  const inactiveClasses =
    'h-10 rounded-input border-[0.5px] border-border bg-surface px-4 text-sm font-medium text-body hover:bg-zebra';
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Validation Status">
      <button
        type="button"
        aria-pressed={allActive}
        onClick={onClear}
        className={allActive ? activeClasses : inactiveClasses}
      >
        ALL
      </button>
      {STATUS_OPTIONS.map(option => {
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

- [ ] **Step 2: Swap the state and query param**

In the same file:

1. Replace `const [validatedFilter, setValidatedFilter] = useState('');` (line 340) with:

```tsx
  const [statusFilters, setStatusFilters] = useState<string[]>([]);
```

2. In the `setPage(1)` effect deps (line 404) replace `validatedFilter` with `statusFilters`:

```tsx
  useEffect(() => {
    setPage(1);
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, statusFilters, precinctSearch]);
```

3. In `fetchPrecincts`, replace line 419 (`if (validatedFilter) params.set('validation_status', validatedFilter);`) with:

```tsx
      if (statusFilters.length > 0) params.set('validation_status', statusFilters.join(','));
```

and add `statusFilters` to the `useCallback` dependency array (line 434), replacing `validatedFilter`.

4. Add a toggle handler below the state declarations:

```tsx
  const toggleStatusFilter = (value: string) => {
    setStatusFilters(prev =>
      prev.includes(value) ? prev.filter(v => v !== value) : [...prev, value],
    );
  };
```

- [ ] **Step 3: Replace the dropdown in the JSX**

Replace the `FilterSelect` block for the status (lines 524–536) with:

```tsx
            <div className="mt-4">
              <FilterButtonGroup
                selected={statusFilters}
                onToggle={toggleStatusFilter}
                onClear={() => setStatusFilters([])}
              />
            </div>
```

The "Validation Status" `<h2>` and the Apply button stay unchanged.

- [ ] **Step 4: Verify lint and build**

Run (from repo root): `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: lint clean; Next.js build succeeds.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/\(main\)/validate/page.tsx
git commit -m "feat(web): replace validation status dropdown with multi-select buttons"
```

---

### Task 7: Frontend — Scan Status / Transmission Status / Discrepancy columns

**Files:**
- Modify: `apps/web/src/app/(main)/validate/page.tsx`

**Interfaces:**
- Consumes: `scan_count`, `has_electronic`, `transmission_status`, `discrepancy` row fields from Task 5.

- [ ] **Step 1: Update the row interface and display helpers**

1. Extend `PrecinctRow` (line 17) with:

```ts
  scan_count?: number;
  has_electronic?: boolean;
  transmission_status?: string;
  discrepancy?: string;
```

2. Change `getStatusText` (lines 42–46) to the new labels:

```ts
function getStatusText(status: string): string {
  if (status === 'Yes') return 'Complete';
  if (status === 'Partial') return 'Partial';
  return 'None';
}
```

(`getStatusTextClass` / `getStatusPillClass` keep their `'Yes'/'Partial'` keys — colors are unchanged: None red, Partial amber, Complete green.)

3. Add helpers after `getStatusPillClass` (after line 60):

```ts
function getTransmissionText(value: string): string {
  return value === 'Complete' ? 'Complete' : 'No Data';
}

function getTransmissionTextClass(value: string): string {
  return value === 'Complete' ? 'text-green-700' : 'text-body';
}

function getTransmissionPillClass(value: string): string {
  return value === 'Complete' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-body';
}

function getDiscrepancyTextClass(value: string): string {
  if (value === 'Yes') return 'text-alert';
  if (value === 'No') return 'text-green-700';
  return 'text-body';
}

function getDiscrepancyPillClass(value: string): string {
  if (value === 'Yes') return 'bg-red-100 text-alert';
  if (value === 'No') return 'bg-green-100 text-green-700';
  return 'bg-gray-100 text-body';
}
```

- [ ] **Step 2: Add the table columns**

1. In the `<thead>` row replace `<th className="px-4 py-4 text-right">Status</th>` (line 599) with:

```tsx
                      <th className="px-4 py-4 text-right">Scan Status</th>
                      <th className="px-4 py-4 text-right">Transmission Status</th>
                      <th className="px-4 py-4 text-right">Discrepancy</th>
```

2. Change the table `min-w-[960px]` (line 589) to `min-w-[1120px]`.

3. In the body row replace the status `<td>` (lines 627–629) with:

```tsx
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getStatusTextClass(row.validation_status)}`}>
                          {getStatusText(row.validation_status)}
                        </td>
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getTransmissionTextClass(row.transmission_status || 'No Data')}`}>
                          {getTransmissionText(row.transmission_status || 'No Data')}
                        </td>
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getDiscrepancyTextClass(row.discrepancy || 'No Data')}`}>
                          {row.discrepancy || 'No Data'}
                        </td>
```

- [ ] **Step 3: Add the fields to the mobile `PrecinctCard`**

In `PrecinctCard`, keep the existing status pill (lines 234–236) unchanged, and add a pills row right after the `<p className="mt-1 text-2xl ...">` line (line 238):

```tsx
      <div className="mt-3 flex flex-wrap gap-2">
        <span className={`rounded-xl px-3 py-1 text-xs font-semibold ${getTransmissionPillClass(row.transmission_status || 'No Data')}`}>
          Transmission: {getTransmissionText(row.transmission_status || 'No Data')}
        </span>
        <span className={`rounded-xl px-3 py-1 text-xs font-semibold ${getDiscrepancyPillClass(row.discrepancy || 'No Data')}`}>
          Discrepancy: {row.discrepancy || 'No Data'}
        </span>
      </div>
```

- [ ] **Step 4: Verify lint and build**

Run (from repo root): `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: lint clean; build succeeds.

- [ ] **Step 5: Manual smoke test with sample data**

If a local Postgres + DuckDB environment is available: load `ref_precincts` from the ETL reference CSV, ingest `sample-csv/results-36070001.csv` and `sample-csv/results-70080006.csv` into the ETL output tree (per docs/etl.md), insert sample `scan_records`, then run `pnpm --filter @ppcrv/web dev` and confirm on `/validate`:
- ALL shows everything; toggling PARTIAL SCANNED + COMPLETE SCANNED shows the union; ALL clears.
- Transmission Status shows `Complete` only for precincts in the Parquet tree.
- Discrepancy shows `Yes`/`No`/`No Data` per the any-record logic.

If the environment is unavailable: `TODO: confirm — could not determine from source` the runtime behavior locally; rely on the Task 5 unit tests for semantics.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/app/\(main\)/validate/page.tsx
git commit -m "feat(web): scan status rename plus transmission and discrepancy columns"
```

---

### Task 8: Docs and changelog

**Files:**
- Modify: `docs/web.md` (§4.2 API consumption, §3.1 filter UI description)
- Modify: `docs/api.md` (PrecinctController contract)
- Create: `docs/changelog/2026-09-06-validate-status-filters-columns.md`

- [ ] **Step 1: Update `docs/api.md`**

In the PrecinctController section, replace the `validation_status?` bullet (currently `@IsIn(['No','Partial','Yes'])` single value) with:

```markdown
- `validation_status?` — comma-separated multi-select filter. Valid values:
  `NONE` (scan_count = 0), `PARTIAL` (scan_count = 1), `COMPLETE`
  (scan_count ≥ 2), `WITH_ELECTRONIC` (has Parquet data), `NO_ELECTRONIC`
  (no Parquet data), `NO_DATA` (no scans and no Parquet data). Multiple
  values are OR'd. Example: `?validation_status=PARTIAL,WITH_ELECTRONIC`.
- Each row additionally carries `scan_count`, `has_electronic`,
  `transmission_status` (`Complete` when the precinct has Parquet data, else
  `No Data`), and `discrepancy` (`Yes` when any scan record disagrees with
  the current Parquet results, `No` when scanned + electronic and fully
  agreeing, `No Data` otherwise). `discrepancy` is computed live per page via
  DuckDB; `scan_records.has_discrepancy` is not used for it.
- Backing table `precinct_parquet_status (precinct_id, has_electronic)` is
  created at API boot and lazily refreshed (one DuckDB `DISTINCT` query)
  whenever the Parquet directory mtime changes; a failed refresh keeps the
  previous contents and retries on the next request.
```

- [ ] **Step 2: Update `docs/web.md`**

In §4.2, update the `GET /api/precincts` parameter description to say `validation_status` is a comma-separated multi-select (`NONE|PARTIAL|COMPLETE|WITH_ELECTRONIC|NO_ELECTRONIC|NO_DATA`) and note the three new row fields. In the §3.1 filter UI description, replace the Validation Status dropdown text with: a multi-select toggle button group — `ALL` (default, clears), `PARTIAL SCANNED`, `COMPLETE SCANNED`, `WITH ELECTRONIC DATA`, `NO ELECTRONIC DATA`, `NO DATA` — union semantics. Note the table now has 10 columns: Precinct ID, Region, Province, Municipality, Barangay, Clustered Precinct, Registered Voters, Scan Status (None/Partial/Complete), Transmission Status (Complete/No Data), Discrepancy (Yes/No/No Data).

- [ ] **Step 3: Create the changelog entry**

Create `docs/changelog/2026-09-06-validate-status-filters-columns.md`:

```markdown
# 2026-09-06 — /validate multi-select status filters + new columns

- Replaced the Validation Status dropdown with a multi-select button group:
  ALL (default), PARTIAL SCANNED, COMPLETE SCANNED, WITH ELECTRONIC DATA,
  NO ELECTRONIC DATA, NO DATA. Multiple selections union; ALL clears.
- Renamed the Status column to Scan Status with labels None / Partial /
  Complete (API codes unchanged: No / Partial / Yes).
- Added Transmission Status (Complete when the precinct has Parquet data,
  else No Data) backed by the lazily-refreshed `precinct_parquet_status`
  table — one DuckDB DISTINCT query per Parquet publish.
- Added a live Discrepancy column (Yes / No / No Data) computed per page by
  comparing `scan_records.qr_parsed` against batched Parquet results; the
  stored `scan_records.has_discrepancy` is no longer used for display.
- API: `validation_status` now accepts a comma-separated multi-select;
  rows carry `scan_count`, `has_electronic`, `transmission_status`,
  `discrepancy`.
```

- [ ] **Step 4: Commit**

```bash
git add docs/web.md docs/api.md docs/changelog/2026-09-06-validate-status-filters-columns.md
git commit -m "docs: document multi-select validation status filters and new precinct columns"
```

---

### Task 9: Full verification

- [ ] **Step 1: Run the entire API test suite with coverage**

Run (from `apps/api`): `npx jest --coverage`
Expected: all suites PASS; line coverage ≥ 80% overall (per AGENTS.md target).

- [ ] **Step 2: Lint and build the web app**

Run (from repo root): `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: clean lint; successful production build.

- [ ] **Step 3: Build the API**

Run (from repo root): `pnpm --filter @ppcrv/api build`
Expected: Nest build succeeds.

- [ ] **Step 4: Commit any remaining fixes**

If any fix was needed, commit it; otherwise skip:

```bash
git status --short
```

```bash
git add apps/ docs/
git commit -m "fix: address issues found during full verification"
```
