# Volunteer Latest-2 Scan Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enforce that the 2 most recent scan records of any precinct were scanned by 2 different volunteers, rejecting a same-volunteer re-scan with a friendly 409.

**Architecture:** `ScanService.upload()` becomes transactional: BEGIN → advisory lock on the precinct → read latest 2 records → reject with `ConflictException` if the requesting user appears → INSERT stamped with the authenticated username → COMMIT. Identity comes from `req.user` (JWT session), never the client. Web `/qr-scanner` drops the hardcoded `scanned_by: 'Volunteer'`.

**Tech Stack:** NestJS 11, raw `pg` (no ORM), Jest 30 + ts-jest, Next.js 15 (no test framework on web).

**Spec:** `docs/superpowers/specs/2026-09-11-volunteer-latest-2-scan-guard-design.md`

## Global Constraints

- Identity is stamped server-side from the authenticated session; the client-supplied `scanned_by` DTO field is kept (global `ValidationPipe` uses `forbidNonWhitelisted: true`) but **ignored**.
- Rejection message verbatim: `This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan.` → HTTP 409 `ConflictException`.
- Legacy rows (`scanned_by` = `'Volunteer'` or `NULL`) are treated as no owner — they never block.
- A third volunteer may still scan: only the latest 2 must differ from each other.
- Latest-2 query ordering must match `getPrecinctRecords`: `ORDER BY scanned_at DESC, id DESC LIMIT 2`.
- Use `Number.parseInt()`, `node:` prefix for Node builtins (AGENTS.md code style).
- Mock-only unit tests mock `pg` at module top; integration tests skip silently when Postgres is down (`itDb()` pattern).

---

### Task 1: ScanService — transactional upload with latest-2 volunteer guard

**Files:**
- Modify: `apps/api/src/modules/scan/scan.service.ts` (upload method, line 245-293; imports line 1)
- Test: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`

**Interfaces:**
- Consumes: existing `this.pool` (`pg.Pool`), `this.parseMetadataQr()`, `this.discrepancyStatus?.updateForPrecinct(precinct_id, db_results)`.
- Produces: `upload(dto: ScanUploadDto, scannedBy: string): Promise<{ id: number; uploaded: boolean; validation_status: string; scan_count: number }>` — Task 2's controller passes `req.user.username` as `scannedBy`. Throws `ConflictException` (409) when `scannedBy` appears in the latest 2 records' `scanned_by`.

- [ ] **Step 1: Write the failing tests**

In `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`:

1a. Replace the pool mock (lines 10-15) so `pool.connect()` returns a fake transaction client:

```ts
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
```

1b. Add to `beforeEach` (after the existing resets):

```ts
mockClientQuery.mockReset();
mockRelease.mockReset();
```

1c. Replace the entire `describe('upload', ...)` block (lines 1010-1131) with:

```ts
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
});
```

Note: the old `describe('upload discrepancy persistence', ...)` block (lines 1133-1152) is replaced by the version above — do not keep both.

- [ ] **Step 2: Run tests to verify they fail**

```bash
pnpm --filter @pprcv/api exec jest src/modules/scan/__tests__/scan.service.unit.spec.ts --coverage=false
```

Expected: FAIL — the new tests reject with a TypeError/undefined instead of 409 (`svc.upload` ignores the second argument), and the transaction-SQL assertions fail because no `connect` exists yet.

- [ ] **Step 3: Implement**

In `apps/api/src/modules/scan/scan.service.ts`:

3a. Add `ConflictException` to the first import:

```ts
import { Injectable, OnModuleInit, NotFoundException, Optional, ConflictException } from '@nestjs/common';
```

3b. Replace the whole `upload` method (lines 245-293) with:

```ts
async upload(
  dto: ScanUploadDto,
  scannedBy: string,
): Promise<{ id: number; uploaded: boolean; validation_status: string; scan_count: number }> {
  const client = await this.pool.connect();
  try {
    await client.query('BEGIN');

    // Serialize concurrent uploads of the same precinct so two racing
    // uploads cannot both pass the latest-2 check below.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [dto.precinct_id]);

    // Invariant: the 2 most recent records must be scanned by 2 different
    // volunteers. Legacy rows ('Volunteer'/NULL) never match a real username
    // and are treated as no owner.
    const latest = await client.query(
      `SELECT scanned_by FROM scan_records
       WHERE precinct_id = $1
       ORDER BY scanned_at DESC, id DESC
       LIMIT 2`,
      [dto.precinct_id],
    );
    if (latest.rows.some(r => r.scanned_by === scannedBy)) {
      throw new ConflictException(
        'This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan.',
      );
    }

    const countResult = await client.query(
      'SELECT COUNT(*) FROM scan_records WHERE precinct_id = $1',
      [dto.precinct_id],
    );
    const existingCount = Number.parseInt(countResult.rows[0].count, 10);

    // Extract VCM metadata (hashes, turnout stats) from the raw QR codes so
    // every scan record carries the report details regardless of which page
    // performed the scan (/compare or /qr-scanner).
    const metadata =
      this.parseMetadataQr(dto.qr_raw_1 || '') ??
      this.parseMetadataQr(dto.qr_raw_2 || '') ??
      this.parseMetadataQr(dto.qr_raw_3 || '') ??
      undefined;

    const result = await client.query(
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
        scannedBy,
        metadata?.report_hash ?? null,
        metadata?.result_hash ?? null,
        metadata?.registered_voters ?? null,
        metadata?.cast_ballots ?? null,
      ],
    );

    const newCount = existingCount + 1;
    const newStatus = newCount === 1 ? 'Partial' : 'Yes';

    await client.query('COMMIT');

    if (this.discrepancyStatus) {
      await this.discrepancyStatus.updateForPrecinct(dto.precinct_id, dto.db_results ?? null);
    }

    return { id: result.rows[0].id, uploaded: true, validation_status: newStatus, scan_count: newCount };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
pnpm --filter @pprcv/api exec jest src/modules/scan/__tests__/scan.service.unit.spec.ts --coverage=false
```

Expected: PASS (all suites). If other suites in this file reference the old single-arg `upload`, fix them the same way — nothing else in this file calls `upload`.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/scan/scan.service.ts apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts
git commit -m "feat(api): block same-volunteer re-scan within a precinct's latest 2 records"
```

---

### Task 2: Controller wiring + integration test updates

**Files:**
- Modify: `apps/api/src/modules/scan/scan.controller.ts:21-24`
- Test: `apps/api/src/modules/scan/__tests__/scan.service.spec.ts` (upload describe, lines 155-168)
- Test: `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts` (upload describe, lines 106-118)

**Interfaces:**
- Consumes: `ScanService.upload(dto, scannedBy)` from Task 1; `SafeUser` from `../auth/auth.types` (has `username: string`).
- Produces: `POST /api/scan/upload` now rejects with 409 + the friendly message; `scanned_by` in the request body is ignored. Task 3 relies on the 409 response body shape `{ statusCode: 409, message: '...' }`.

- [ ] **Step 1: Update the controller**

Replace the whole content of `apps/api/src/modules/scan/scan.controller.ts` with:

```ts
import { Controller, Post, Get, Body, Query, Param, Req } from '@nestjs/common';
import { Request } from 'express';
import { ScanService } from './scan.service';
import { ScanCompareDto } from './dto/scan-compare.dto';
import { ScanParseDto } from './dto/scan-parse.dto';
import { ScanUploadDto } from './dto/scan-upload.dto';
import { SafeUser } from '../auth/auth.types';

interface AuthedRequest extends Request {
  user?: SafeUser;
}

@Controller('api/scan')
export class ScanController {
  constructor(private readonly scanService: ScanService) {}

  @Post('compare')
  async compare(@Body() dto: ScanCompareDto) {
    return this.scanService.compare(dto);
  }

  @Post('parse')
  async parse(@Body() dto: ScanParseDto) {
    return this.scanService.parse(dto);
  }

  @Post('upload')
  async upload(@Body() dto: ScanUploadDto, @Req() req: AuthedRequest) {
    return this.scanService.upload(dto, req.user?.username ?? '');
  }

  @Get('history')
  async history(@Query('limit') limit?: string) {
    const parsed = limit ? Number.parseInt(limit, 10) : 50;
    const safeLimit = Number.isNaN(parsed) || parsed < 1 ? 50 : parsed;
    return this.scanService.getHistory(safeLimit);
  }

  @Get('precinct-status/:id')
  async precinctStatus(@Param('id') id: string) {
    return this.scanService.getPrecinctStatus(id);
  }

  @Get('precinct/:id/records')
  async precinctRecords(@Param('id') id: string) {
    return this.scanService.getPrecinctRecords(id);
  }
}
```

- [ ] **Step 2: Update the integration tests**

2a. In `apps/api/src/modules/scan/__tests__/scan.service.spec.ts`, replace the `describe('upload', ...)` block with:

```ts
describe('upload', () => {
  /** upload() manages its own transaction via pool.connect(), so it must run
      on the real pool, not the per-test BEGIN/ROLLBACK tx client. Rows are
      deleted afterwards to keep the DB clean. */
  itDb('should insert a scan record and return id', async () => {
    (service as any).pool = originalPool;
    const uniqueId = `TEST_${Date.now() % 100000}`;
    try {
      const result = await service.upload(
        { precinct_id: uniqueId, qr_raw_1: 'test-data', has_discrepancy: false, scanned_by: 'ignored' },
        'test-volunteer',
      );
      expect(result).toHaveProperty('id');
      expect(result.uploaded).toBe(true);
      expect(result.validation_status).toBe('Partial');
    } finally {
      await originalPool.query('DELETE FROM scan_records WHERE precinct_id = $1', [uniqueId]);
      (service as any).pool = originalPool;
    }
  });

  itDb('should reject a second upload by the same volunteer with 409', async () => {
    (service as any).pool = originalPool;
    const uniqueId = `TEST_${Date.now() % 100000}`;
    try {
      await service.upload({ precinct_id: uniqueId, qr_raw_1: 'first' }, 'guard-volunteer');
      await expect(
        service.upload({ precinct_id: uniqueId, qr_raw_1: 'second' }, 'guard-volunteer'),
      ).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('another volunteer'),
      });
    } finally {
      await originalPool.query('DELETE FROM scan_records WHERE precinct_id = $1', [uniqueId]);
      (service as any).pool = originalPool;
    }
  });

  itDb('should allow a different volunteer as the second scan', async () => {
    (service as any).pool = originalPool;
    const uniqueId = `TEST_${Date.now() % 100000}`;
    try {
      await service.upload({ precinct_id: uniqueId, qr_raw_1: 'first' }, 'guard-volunteer-a');
      const result = await service.upload({ precinct_id: uniqueId, qr_raw_1: 'second' }, 'guard-volunteer-b');
      expect(result.uploaded).toBe(true);
      expect(result.validation_status).toBe('Yes');
    } finally {
      await originalPool.query('DELETE FROM scan_records WHERE precinct_id = $1', [uniqueId]);
      (service as any).pool = originalPool;
    }
  });
});
```

2b. In `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts`, replace the `describe('POST /api/scan/upload', ...)` block with:

```ts
describe('POST /api/scan/upload', () => {
  itDb('should upload with the session username and return id', async () => {
    (service as any).pool = originalPool; // upload manages its own transaction
    const uniqueId = `TEST_${Date.now() % 100000}`;
    try {
      const result = await controller.upload(
        {
          precinct_id: uniqueId,
          qr_raw_1: 'test-data',
          has_discrepancy: false,
          scanned_by: 'ignored-by-server',
        },
        { user: { id: 1, username: 'controller-test-volunteer', role: 'VOLUNTEER' } } as any,
      );
      expect(result).toHaveProperty('id');
      expect(result.uploaded).toBe(true);
    } finally {
      await originalPool.query('DELETE FROM scan_records WHERE precinct_id = $1', [uniqueId]);
      (service as any).pool = originalPool;
    }
  });
});
```

- [ ] **Step 3: Run the full scan test suite**

```bash
pnpm --filter @pprcv/api exec jest src/modules/scan --coverage=false
```

Expected: PASS. Integration tests silently skip when Postgres is down (the `itDb` guard); unit tests must pass regardless.

- [ ] **Step 4: Typecheck the API**

```bash
pnpm --filter @pprcv/api exec tsc --noEmit
```

Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/scan/scan.controller.ts apps/api/src/modules/scan/__tests__/scan.service.spec.ts apps/api/src/modules/scan/__tests__/scan.controller.spec.ts
git commit -m "feat(api): stamp upload identity from JWT session and surface 409 duplicate-volunteer rejection"
```

---

### Task 3: Web — drop hardcoded scanned_by, rely on server message

**Files:**
- Modify: `apps/web/src/app/(main)/qr-scanner/page.tsx:126-159` (handleUpload)

**Interfaces:**
- Consumes: `POST /api/scan/upload` 409 body `{ statusCode, message, error }` from Task 2.
- Produces: none (frontend only). The existing error path (`errData.message`, lines 146-148) renders the 409 message in the error stage.

- [ ] **Step 1: Remove the hardcoded scanned_by field**

In `handleUpload`, the body becomes:

```ts
body: JSON.stringify({
  precinct_id: parsed.precinct_id,
  qr_raw_1: values[0] || '',
  qr_raw_2: values[1] || '',
  qr_raw_3: values[2] || '',
  qr_parsed: parsed.qr_parsed,
  db_results: [],
  has_discrepancy: false,
  discrepancy_details: [],
}),
```

(The `scanned_by: 'Volunteer',` line is deleted; no other lines change.)

- [ ] **Step 2: Lint the web app**

```bash
pnpm --filter @pprcv/web lint
```

Expected: no errors. (Web has no test framework — AGENTS.md excludes it from coverage.)

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/app/\(main\)/qr-scanner/page.tsx
git commit -m "feat(web): drop hardcoded scanned_by; server stamps identity from session"
```

---

### Task 4: Docs sync (api.md, web.md)

**Files:**
- Modify: `docs/api.md` (§4 ScanController table, `POST /api/scan/upload` row ~line 113)
- Modify: `docs/web.md` (§4.2 endpoint table, `POST /api/scan/upload` row ~line 175)

**Interfaces:**
- Consumes: the shipped behavior from Tasks 1-3.
- Produces: documentation matching the code (per the cross-cutting requirement to keep docs accurate).

- [ ] **Step 1: Update api.md**

In the `POST /api/scan/upload` row, replace the response/notes text with:

```markdown
| POST | `/api/scan/upload` | `ScanUploadDto`: precinct_id, geography?, `qr_raw_1..3?`, `qr_parsed?`, `db_results?`, `has_discrepancy?`, `discrepancy_details?`, `scanned_by?` (ignored — see below) | `{ id, uploaded: true, validation_status: 'Partial'\|'Yes', scan_count }`; any number of scans per precinct is allowed, but the 2 most recent records must be scanned by 2 different volunteers: `scanned_by` is stamped server-side from the JWT session (`req.user.username`), and a 409 `ConflictException` ("This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan.") is returned when the requesting user already appears in the precinct's latest 2 records. The check runs inside a transaction guarded by `pg_advisory_xact_lock(hashtext(precinct_id))` so concurrent uploads cannot race past it; legacy rows with `scanned_by` = `'Volunteer'`/`NULL` are treated as no owner |
```

- [ ] **Step 2: Update web.md**

In the `POST /api/scan/upload` row, change the response-shape cell to:

```markdown
`{ validation_status, scan_count }`; a 409 rejection with the message "This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan." when the same volunteer re-scans within the latest 2 — surfaced in the page's error alert
```

- [ ] **Step 3: Commit**

```bash
git add docs/api.md docs/web.md
git commit -m "docs: document latest-2 distinct-volunteer upload guard"
```
