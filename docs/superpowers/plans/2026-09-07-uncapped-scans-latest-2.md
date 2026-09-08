# Uncapped Scans with Latest-2 Validation Semantics — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow volunteers to scan a precinct any number of times while validation behaves as if only the 2 most recent scans exist (status, detail page, and discrepancy flag all scope to the latest 2; older records stay for audit).

**Architecture:** API-only change, no schema or web changes. Remove the 409 upload guard, `LIMIT 2` the detail-page records query, and window-function-scope the discrepancy computation to the latest 2 records per precinct. Status thresholds (0→None, 1→Partial, ≥2→Complete) are already identical under latest-2 semantics and stay untouched.

**Tech Stack:** NestJS 11, raw `pg.Pool` (no ORM), Jest 30 + ts-jest mock-based unit tests.

**Spec:** `docs/superpowers/specs/2026-09-07-uncapped-scans-latest-2-design.md`

## Global Constraints

- Mock-only unit tests mock `pg` at module top and instantiate services directly (repo `AGENTS.md` pattern).
- Use `Number.parseInt()` (never global `parseInt()`).
- Test file naming: `*.unit.spec.ts` for mock-only tests.
- `#comment` / explanatory comments follow existing file style (files already carry explanatory comments — keep them when editing nearby code).
- Run jest from `apps/api`: `npx jest <path>` (add `--coverage` for the final full run).
- No web (`apps/web`) code changes.

---

### Task 1: Remove the 2-scan upload conflict in `ScanService.upload()`

**Files:**
- Modify: `apps/api/src/modules/scan/scan.service.ts:245-253`
- Test: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `upload()` never throws `ConflictException`; response contract unchanged — `{ id: number; uploaded: true; validation_status: 'Partial' | 'Yes'; scan_count: number }` where `scan_count` is the true running total.

- [ ] **Step 1: Replace the failing-behavior test (TDD)**

In `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`:

Remove the now-unused import at the top (line 2):

```ts
import { ConflictException } from '@nestjs/common';
```

(keep the other imports from `@nestjs/common` on that line if any — check first; currently only `ConflictException` is imported from it in this file).

Replace the test at lines 1064-1074:

```ts
it('throws ConflictException when already fully validated', async () => {
  const svc = makeScanService();
  mockQuery.mockResolvedValueOnce({ rows: [{ count: '2' }] });

  await expect(svc.upload({
    precinct_id: '01010001',
    qr_raw_1: 'test-data',
    has_discrepancy: false,
    scanned_by: 'Test',
  })).rejects.toThrow(ConflictException);
});
```

with:

```ts
it('accepts a third scan for a precinct and reports complete status', async () => {
  const svc = makeScanService();
  mockQuery
    .mockResolvedValueOnce({ rows: [{ count: '2' }] }) // COUNT
    .mockResolvedValueOnce({ rows: [{ id: 3 }] }); // INSERT

  const result = await svc.upload({
    precinct_id: '01010001',
    qr_raw_1: 'test-data-3',
    has_discrepancy: false,
    scanned_by: 'Test3',
  });

  expect(result).toEqual({ id: 3, uploaded: true, validation_status: 'Yes', scan_count: 3 });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run (workdir `apps/api`): `npx jest src/modules/scan/__tests__/scan.service.unit.spec.ts`
Expected: FAIL — `rejects.toThrow(ConflictException)` gone but the new test fails because the service still throws `ConflictException: Precinct already fully validated (2 scans recorded)`.

- [ ] **Step 3: Implement — delete the conflict block**

In `apps/api/src/modules/scan/scan.service.ts`, replace lines 245-253:

```ts
  async upload(dto: ScanUploadDto): Promise<{ id: number; uploaded: boolean; validation_status: string; scan_count: number }> {
    const countResult = await this.pool.query(
      'SELECT COUNT(*) FROM scan_records WHERE precinct_id = $1',
      [dto.precinct_id],
    );
    const existingCount = Number.parseInt(countResult.rows[0].count, 10);
    if (existingCount >= 2) {
      throw new ConflictException('Precinct already fully validated (2 scans recorded)');
    }
```

with (pre-count retained only to compute the running total; no exception):

```ts
  async upload(dto: ScanUploadDto): Promise<{ id: number; uploaded: boolean; validation_status: string; scan_count: number }> {
    const countResult = await this.pool.query(
      'SELECT COUNT(*) FROM scan_records WHERE precinct_id = $1',
      [dto.precinct_id],
    );
    const existingCount = Number.parseInt(countResult.rows[0].count, 10);
```

Then remove `ConflictException` from the import on line 1 if it is now unused anywhere in the file (check: it is only used by the deleted block).

Also update the class doc comment on `deriveValidationStatus` (lines 15-23) only if wording claims a 2-scan cap — it does not ("2 scans → 'Yes'"), so leave it.

- [ ] **Step 4: Run tests to verify they pass**

Run (workdir `apps/api`): `npx jest src/modules/scan/__tests__/scan.service.unit.spec.ts src/modules/scan/__tests__/scan.controller.spec.ts`
Expected: PASS (all upload tests green, including the new third-scan test).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/scan/scan.service.ts apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts
git commit -m "feat(api): allow unlimited scans per precinct (drop 409 at 2 scans)"
```

---

### Task 2: Limit `/validate/:id` detail page to the 2 latest scan records

**Files:**
- Modify: `apps/api/src/modules/scan/scan.service.ts:346-353` (`getPrecinctRecords`)
- Test: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `getPrecinctRecords(precinctId)` returns at most 2 `scan_records` (the 2 most recent), consumed by `GET /api/scan/precinct/:id/records` and rendered by `apps/web/src/app/(main)/validate/[precinctId]/page.tsx` (no web change needed).

- [ ] **Step 1: Write the failing test**

In `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts`, inside `describe('getPrecinctRecords', ...)` (after the `'throws NotFoundException when precinct not found'` test, ~line 1224):

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run (workdir `apps/api`): `npx jest src/modules/scan/__tests__/scan.service.unit.spec.ts`
Expected: FAIL — records SQL has no `id DESC` tiebreaker and no `LIMIT 2`.

- [ ] **Step 3: Implement**

In `apps/api/src/modules/scan/scan.service.ts`, replace lines 346-353:

```ts
    const records = await this.pool.query(
      `SELECT id, scanned_by, scanned_at, has_discrepancy, discrepancy_details,
              qr_parsed, report_hash, result_hash, registered_voters, ballots_counted
       FROM scan_records
       WHERE precinct_id = $1
       ORDER BY scanned_at DESC`,
      [precinctId],
    );
```

with:

```ts
    // Only the 2 most recent records are surfaced for validation display;
    // older records stay in the table for auditing (see /api/scan/history).
    const records = await this.pool.query(
      `SELECT id, scanned_by, scanned_at, has_discrepancy, discrepancy_details,
              qr_parsed, report_hash, result_hash, registered_voters, ballots_counted
       FROM scan_records
       WHERE precinct_id = $1
       ORDER BY scanned_at DESC, id DESC
       LIMIT 2`,
      [precinctId],
    );
```

- [ ] **Step 4: Run tests to verify they pass**

Run (workdir `apps/api`): `npx jest src/modules/scan/__tests__/scan.service.unit.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/scan/scan.service.ts apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts
git commit -m "feat(api): show only the 2 latest scan records on precinct detail"
```

---

### Task 3: Scope the discrepancy flag to the 2 latest scans

**Files:**
- Modify: `apps/api/src/modules/precinct/discrepancy-status.service.ts:177-191` (`fetchQrResults`)
- Test: `apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `fetchQrResults(ids)` returns only the 2 most recent records per precinct (private method; affects `updateForPrecinct()` and `recomputeChunk()` behavior). Public signatures unchanged.

- [ ] **Step 1: Write the failing test**

In `apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`, add after the `'updateForPrecinct upserts the any-record value vs the given parquet results'` test (~line 136):

```ts
it('scopes qr fetching to the 2 most recent records per precinct', async () => {
  poolQuery.mockResolvedValueOnce(
    mockQueryResult([
      { precinct_id: '01010001', qr_parsed: qrContest({ 'Candidate A': 5 }) },
    ]),
  );
  await service.updateForPrecinct('01010001', [
    { contest_code: '00000001', contest_name: 'T', category: 'C', candidates: [{ candidate: 'Candidate A', party: '', votes: 7 }] },
  ]);

  const sql = poolQuery.mock.calls[0][0] as string;
  expect(sql).toContain('ROW_NUMBER() OVER (PARTITION BY precinct_id ORDER BY scanned_at DESC, id DESC)');
  expect(sql).toContain('rn <= 2');
});
```

Also rename the existing test title on line 118 from `'updateForPrecinct upserts the any-record value vs the given parquet results'` to `'updateForPrecinct upserts the latest-2 value vs the given parquet results'` (semantics changed from any-record to latest-2).

- [ ] **Step 2: Run the test to verify it fails**

Run (workdir `apps/api`): `npx jest src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`
Expected: FAIL — SQL has no `ROW_NUMBER` window function.

- [ ] **Step 3: Implement**

In `apps/api/src/modules/precinct/discrepancy-status.service.ts`, replace the query in `fetchQrResults` (lines 178-182):

```ts
    const result = await this.pool.query(
      `SELECT precinct_id, qr_parsed FROM scan_records
       WHERE precinct_id = ANY($1) AND qr_parsed IS NOT NULL`,
      [ids],
    );
```

with:

```ts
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
```

- [ ] **Step 4: Run tests to verify they pass**

Run (workdir `apps/api`): `npx jest src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts`
Expected: PASS (existing chunked-recompute and upsert tests still green — they mock query results and are SQL-shape agnostic).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/precinct/discrepancy-status.service.ts apps/api/src/modules/precinct/__tests__/discrepancy-status.service.unit.spec.ts
git commit -m "feat(api): compute precinct discrepancy from only the 2 latest scans"
```

---

### Task 4: Update docs and run the full API suite

**Files:**
- Modify: `docs/api.md` (§4 ScanController table rows for `upload` and `precinct/:id/records`; §9 error-handling bullet)

**Interfaces:**
- Consumes: Tasks 1-3 merged behavior.
- Produces: docs match code.

- [ ] **Step 1: Update `docs/api.md`**

1. §4, `POST /api/scan/upload` row — replace
   `**409 Conflict** if precinct already has 2 scans (`scan.service.ts:245-247`)`
   with
   `accepts any number of scans per precinct (no 409); the 2 most recent records drive validation display`
2. §4, `GET /api/scan/precinct/:id/records` row — after "`scan_records: [...]`" add
   `— limited to the 2 most recent scans per precinct (older records remain in `scan_records` for audit via `/api/scan/history`)`
3. §9 error bullet — remove `409 ConflictException (third scan for a precinct)` from the list of mapped exceptions (keep 400/404 etc.).

- [ ] **Step 2: Run the full API test suite**

Run (workdir `apps/api`): `npx jest --coverage`
Expected: all suites PASS; coverage ≥80% lines.

- [ ] **Step 3: Run lint/typecheck if configured**

Check `apps/api/package.json` scripts for `lint`/`typecheck`-equivalents (`nest build` catches type errors). Run whatever exists; expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add docs/api.md
git commit -m "docs(api): document uncapped scans with latest-2 validation semantics"
```

---

## Self-Review

- **Spec coverage:** upload 409 removal (Task 1), detail-page latest-2 (Task 2), discrepancy latest-2 (Task 3, user decision), docs sync (Task 4). Web changes: none per spec. `/api/scan/history` untouched per spec.
- **Placeholder scan:** none — all steps contain exact code/commands.
- **Type consistency:** `upload()` response shape unchanged (`validation_status: 'Partial' | 'Yes'`, `scan_count` true total) across spec, Task 1 test, and controller tests.
