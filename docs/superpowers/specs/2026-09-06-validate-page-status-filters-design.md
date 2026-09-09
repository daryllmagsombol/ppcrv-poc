# /validate Page: Multi-Select Status Filters + Scan/Transmission/Discrepancy Columns

Date: 2026-09-06
Status: Approved (design)

## Goal

Replace the single-select Validation Status dropdown on `/validate` with a
multi-select button group, rename the Status column to "Scan Status" with new
labels, and add two derived columns: "Transmission Status" and "Discrepancy".
Chosen for efficiency, AWS cost-effectiveness (zero extra infrastructure), and
fast page performance.

## Background (current state)

- `/validate` (`apps/web/src/app/(main)/validate/page.tsx`) renders a
  `FilterSelect` dropdown with `Not Validated | Partial | Validated` and sends
  `validation_status=No|Partial|Yes` to `GET /api/precincts`.
- `precinct.service.ts` derives status in SQL from `scan_records` counts
  (`0 → 'No'`, `1 → 'Partial'`, `>= 2 → 'Yes'`) with a LEFT JOIN subquery.
  Filtering and pagination are fully server-side SQL.
- "Data in parquet" per precinct is determined by the `precinct_code` column
  inside the precinct-level Parquet tree (`PARQUET_BASE_PATH/precinct/**/*.parquet`),
  queried via the DuckDB CLI (`scan.service.ts queryPrecinctResults`).
- `scan_records.has_discrepancy` is persisted at upload time and can be stale:
  results.csv Parquet may be ingested after scans, so a scan recorded before
  Parquet existed has no comparison. The new Discrepancy column therefore
  computes comparisons live and does not use `scan_records.has_discrepancy`.

## Multi-select filter behavior

Button group (toggle buttons, not a dropdown). Values:

| Button | Meaning | SQL condition |
|---|---|---|
| ALL (default) | No filter | (none) |
| PARTIAL SCANNED | `scan_records` count = 1 | `COALESCE(s.scan_count,0) = 1` |
| COMPLETE SCANNED | `scan_records` count > 1 | `COALESCE(s.scan_count,0) >= 2` |
| WITH ELECTRONIC DATA | Precinct has Parquet data | `p.has_electronic = true` |
| NO ELECTRONIC DATA | Precinct has no Parquet data | `COALESCE(p.has_electronic,false) = false` |
| NO DATA | No scans and no Parquet data | `scan_count = 0 AND has_electronic = false` |

- Multiple buttons may be active simultaneously; the result is the **union**
  (OR of the selected conditions, wrapped as one AND term alongside geo/search
  filters).
- ALL is visually active only when no other button is selected; clicking ALL
  clears the selection.
- A precinct with scans but no Parquet data appears under PARTIAL/COMPLETE
  SCANNED only (not NO DATA).

## Design

### 1. Parquet presence: lazy-refreshed Postgres table (Approach C)

- New table `precinct_parquet_status (precinct_id TEXT PRIMARY KEY,
  has_electronic BOOLEAN NOT NULL)`, created at API boot next to
  `scan_records`.
- New `ParquetStatusService`:
  - Caches the Parquet signature in-process (resolved
    `PARQUET_BASE_PATH/precinct` directory mtime; in prod the `current`
    symlink target).
  - On the first precincts request after boot — and whenever the signature
    changes — runs one DuckDB query
    (`SELECT DISTINCT LPAD(CAST(precinct_code AS VARCHAR),8,'0') ...`) and
    rewrites the table in a single transaction (DELETE all + batch INSERT).
    This runs once per ETL publish, not per request.
- Failure handling: if DuckDB fails, keep existing table contents (stale but
  available) and log a warning. If the table is empty because the first
  refresh failed, all precincts degrade to NO ELECTRONIC DATA / `No Data`
  display until a refresh succeeds.

### 2. API: multi-value filter and enriched rows

`GET /api/precincts` (`precinct.controller.ts` → `precinct.service.ts`):

- `PrecinctQueryDto.validation_status` accepts a comma-separated list
  validated against
  `['NONE','PARTIAL','COMPLETE','WITH_ELECTRONIC','NO_ELECTRONIC','NO_DATA']`.
  Invalid values → 400 via class-validator.
- FROM clause gains `LEFT JOIN precinct_parquet_status p ON
  p.precinct_id = r.acm_id`. Selected statuses map to the SQL conditions in
  the table above, OR'd together. COUNT and page queries remain pure SQL, so
  pagination and totals are unchanged.
- SELECT adds `COALESCE(p.has_electronic,false) AS has_electronic`.
- Internal status codes stay `'No'|'Partial'|'Yes'` (no change to
  `deriveValidationStatus`, `precinct-status` endpoint, or detail page); only
  display labels change.

Row enrichment for the current page (max 50 rows), in the same endpoint
response:

- `transmission_status`: `'Complete'` when `has_electronic`, else `'No Data'`.
- `discrepancy` (live, any-record logic):
  - `'Yes'` — precinct has scan records and Parquet data and at least one scan
    record disagrees with the Parquet results.
  - `'No'` — precinct has scan records and Parquet data and no scan record
    disagrees.
  - `'No Data'` — no scan records, no Parquet data, or comparison impossible
    (including DuckDB failure).
- Mechanics: one Postgres query fetches `qr_parsed` for the page's eligible
  precincts; one batched DuckDB query fetches per-precinct candidate votes
  (`WHERE LPAD(precinct_code...) IN (...)`); the existing
  `findDiscrepancies()` matching is extracted into a callable helper and
  reused per pair. If no precinct on the page is eligible, the DuckDB call is
  skipped entirely.

Performance: at most 1 extra DuckDB subprocess call per page load (local CPU
on existing Fargate, no AWS cost); presence set is served from Postgres.

### 3. Frontend: button group + columns

- New `FilterButtonGroup` component replaces the Validation Status dropdown:
  buttons `ALL`, `PARTIAL SCANNED`, `COMPLETE SCANNED`, `WITH ELECTRONIC
  DATA`, `NO ELECTRONIC DATA`, `NO DATA`. State is an array; the query param
  is comma-joined. Existing auto-refetch (`useCallback` dependency) applies
  changes; the Apply button remains for design parity.
- Table columns:
  - "Status" renamed to **"Scan Status"**; labels `'Not validated' → None`,
    `'Partial' → Partial`, `'Validated' → Complete`. Colors: None red,
    Partial amber, Complete green (existing palette).
  - New **"Transmission Status"**: `Complete` (green) / `No Data` (gray).
  - New **"Discrepancy"**: `Yes` (red) / `No` (green) / `No Data` (gray).
  - 10 columns total: bump `min-w` on the table and add the three fields to
    the mobile `PrecinctCard`.

### 4. Tests

- `precinct.service.spec.ts`: new join, multi-status OR conditions, param
  binding, enrichment fields.
- New mock-based unit tests for `ParquetStatusService` (mock `pg` and the
  DuckDB subprocess) and for discrepancy enrichment (mock DuckDB output),
  placed in `__tests__/` adjacent to source, runnable without services.
- `scan_records.has_discrepancy` and the upload-time comparison flow are
  untouched.

### 5. Docs

- `docs/web.md`: filter UI section (button group, statuses).
- `docs/api.md`: `validation_status` multi-value contract, new table,
  `transmission_status` / `discrepancy` response fields, refresh semantics.
- `docs/changelog/`: new entry describing the change.

## Out of scope

- Discrepancy as a filter (display column only).
- Changes to the ETL pipeline or to the detail page (`/validate/[precinctId]`).
- Removing or repurposing the stored `scan_records.has_discrepancy` column.
