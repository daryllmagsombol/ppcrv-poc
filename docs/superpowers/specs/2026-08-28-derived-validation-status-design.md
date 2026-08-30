# Design: Derived Precinct Validation Status

**Date:** 2026-08-28
**Status:** Approved (Approach A, as discussed)

## Problem

A precinct's `validation_status` (`No` / `Partial` / `Yes`) is currently *stored*
in `ref_precincts.validation_status` and written by the API's
`ScanService.upload()` after every scan upload. Consequences:

- `ref_precincts` — nominally a pure reference table — is mutated by the API.
- The column can go stale or be silently reset: re-running the ETL ref load
  with `--fresh` drops and recreates `ref_precincts`, wiping validation status
  even though `scan_records` still exist.
- The truth already lives in `scan_records`: a precinct's scan count uniquely
  determines its status (0 → `No`, 1 → `Partial`, ≥2 → `Yes`; uploads are
  rejected beyond 2 by `ConflictException`).

## Decision

Remove the stored column entirely; derive `validation_status` from
`scan_records` counts at read time (Approach A — derived in a single SQL query
per read path).

Rejected alternatives:

- **B (Postgres view):** cleaner service code but adds a second DDL owner for
  the `ref_*` schema for the benefit of one query.
- **C (two queries merged in TypeScript):** degenerates into A with extra
  round trips; the `total` count already requires the same join.
- **Keep column but stop using it:** stale-data trap.

## Changes

### `apps/api/src/modules/scan/scan.service.ts`

1. `upload()`: remove the `UPDATE ref_precincts SET validation_status` write.
   The returned `validation_status` stays count-derived (unchanged logic:
   1 → `Partial`, 2 → `Yes`).
2. `getPrecinctStatus()`: drop the `ref_precincts` SELECT; derive
   `validation_status` from `scan_count` (0 → `No`, 1 → `Partial`, ≥2 → `Yes`).
   Unknown precincts with 0 scans return `'No'` — same effective result as the
   stored fallback.
3. `onModuleInit()` boot migrations:
   - Remove the obsolete `is_validated` → `validation_status` rename migration.
   - Add `CREATE INDEX IF NOT EXISTS idx_scan_records_precinct_id ON
     scan_records(precinct_id)` (also removes a latent seq-scan in the
     pre-existing per-precinct counts).
   - Add `ALTER TABLE ref_precincts DROP COLUMN IF EXISTS validation_status`
     to clean up existing deployed databases.

### `apps/api/src/modules/precinct/precinct.service.ts`

Single query with `LEFT JOIN (SELECT precinct_id, COUNT(*) AS scan_count FROM
scan_records GROUP BY precinct_id) s ON s.precinct_id = ref_precincts.acm_id`.
The filter and the returned `validation_status` are both expressed as
`CASE WHEN s.scan_count >= 2 THEN 'Yes' WHEN s.scan_count = 1 THEN 'Partial'
ELSE 'No' END`. The response contract (rows including `validation_status`,
`total`, pagination) is unchanged, so the web `/validate` page and
`qr-scanner` need no changes.

### `apps/etl/scripts/load_ref_data.py`

Remove `validation_status` from the `ref_precincts` DDL — `ref_precincts`
becomes a pure reference table again.

### Tests

- `precinct.service.spec.ts` — SQL assertions for the derived-status join.
- `scan.service.unit.spec.ts` — no `ref_precincts` queries in
  `getPrecinctStatus()`/`upload()`; statuses still derived correctly.
- `scan.service.spec.ts` — `{scan_count: 0, validation_status: 'No'}` still
  holds, now derived.

### Docs

- `api.md` §4/§5/§6 — drop "API writes validation_status to ref_precincts";
  state status is derived from `scan_records`.
- `etl.md` §3 — `ref_precincts` no longer carries `validation_status`.

## Performance note

The join is `ref_precincts` (~10⁵ rows) against an aggregate of `scan_records`
(capped at 2 rows per precinct), backed by the new index. The expensive part
of the existing endpoint (`COUNT(*)` over the filtered precinct set) is
unchanged; added CPU is marginal relative to the DuckDB/Parquet queries the
same API serves. Aurora billing (instance-hours + I/O) is unaffected in
practice.

## Error handling

No new failure modes. The join degrades identically to the existing queries;
missing `scan_records` simply yields `scan_count = 0` → `No`.
