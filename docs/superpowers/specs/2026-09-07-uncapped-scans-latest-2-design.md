# Uncapped Scans with Latest-2 Validation Semantics — Design

**Date:** 2026-09-07
**Status:** Approved (Approach A — API-side latest-2 scoping)

## Problem

Volunteers are hard-capped at 2 scans per precinct: `ScanService.upload()` returns
`409 ConflictException` once 2 records exist. The 3rd+ scan is rejected, but the
records must remain for auditing.

## Goal

- Volunteers can scan a precinct any number of times.
- Validation behaves **as if only the 2 most recent scans exist**:
  - 0 effective scans → `No`/`None`, 1 → `Partial`, ≥2 → `Yes`/`Complete`
    (existing thresholds unchanged — identical under latest-2 semantics).
  - `POST /api/scan/upload` never conflicts; 3rd+ uploads succeed.
  - `/validate/:id` detail page shows at most the 2 latest scan records;
    older records stay in `scan_records` for audit (`/api/scan/history` untouched).
  - The precinct-level discrepancy flag is computed from only the 2 latest
    records (user decision), not all records.

## Changes

### 1. `apps/api/src/modules/scan/scan.service.ts` — `upload()`

Remove the `COUNT(*)` pre-check and `ConflictException`. The insert and the
response shape (`{ id, uploaded, validation_status, scan_count }`) stay as-is;
`scan_count` becomes the true running total (informational only — no web page
renders it; `validation_status` is what the UI keys off). `validation_status`
logic is unchanged: `Partial` on effective 1, `Yes` otherwise.

### 2. `apps/api/src/modules/scan/scan.service.ts` — `getPrecinctRecords()`

Add `LIMIT 2` to the per-precinct records query (already
`ORDER BY scanned_at DESC`). The detail page then renders at most 2 cards;
older records remain in the table.

### 3. `apps/api/src/modules/precinct/discrepancy-status.service.ts`

`fetchQrResults()` scopes to the 2 most recent records per precinct using a
window function with an `id` tiebreaker for identical timestamps:

```sql
ROW_NUMBER() OVER (PARTITION BY precinct_id ORDER BY scanned_at DESC, id DESC) <= 2
```

This affects both `updateForPrecinct()` (upload path) and the background
`recomputeChunk()` sweep. With the flag now "latest-2 only", stale audit scans
no longer keep a precinct flagged as having discrepancies.

### 4. Web (`apps/web`)

No logic change needed: no client-side gating exists; the list/detail pages
render whatever the API returns.

## Untouched / unchanged

- `deriveValidationStatus()` and the precinct-list `statusExpr` thresholds.
- `/api/scan/history`, `/api/scan/precinct-status/:id`.
- Role handling: scan endpoints stay any-authenticated-user; volunteers are the
  only audience because middleware redirects admins away from scanner pages.
- Docs note: the 409 row in `docs/api.md` (§4 upload endpoint) becomes obsolete
  and should be updated with the code change.

## Testing

- `scan.service.unit.spec.ts`: replace the ConflictException test with a
  "3rd scan succeeds, status Yes" test; add a `getPrecinctRecords` LIMIT-2 test.
- `discrepancy-status.service.unit.spec.ts`: latest-2 scoping coverage
  (3 records where the oldest disagrees → precinct not flagged).
- Existing suite must pass.
