# /validate Discrepancy Filter + Persisted Discrepancy Status

Date: 2026-09-06
Status: Approved (design)

## Goal

Add a Yes/No filter for the Discrepancy column on `/validate`. Discrepancy values
move from per-page live computation to a persisted, trigger-refreshed table so
the filter and pagination stay pure SQL and the per-page DuckDB subprocess is
removed from the hottest endpoint.

## Design

### Table + service

- `precinct_discrepancy_status (precinct_id TEXT PRIMARY KEY, has_discrepancy
  BOOLEAN NOT NULL, computed_at TIMESTAMP NOT NULL DEFAULT NOW())`, created at
  API boot. Absence of a row = display `'No Data'`.
- New `DiscrepancyStatusService` (precinct module) owns the comparison
  machinery moved from `PageEnrichmentService` (batched qr_parsed fetch +
  batched DuckDB fetch + matcher):
  - `recomputeAll()` — background, single-flight, never blocks requests:
    clears rows for scanned precincts without parquet data (chunked DELETE),
    then per chunk of ~100 scanned+electronic precincts: 1 pg query for
    `qr_parsed` + 1 batched DuckDB query + any-record matching → per-chunk
    upsert (precincts not yet recomputed keep their last-known value).
  - `updateForPrecinct(precinctId, dbResults)` — never rejects: empty/null
    `dbResults` → DELETE the row (No Data); otherwise recompute the
    any-record value over ALL the precinct's stored `qr_parsed` vs the given
    (current) parquet results and upsert.
- `ParquetStatusService` gains `onSignatureChange(listener)`: listeners fire
  (individually guarded) after each successful signature refresh, including
  the first boot refresh. `DiscrepancyStatusService` registers itself → one
  `recomputeAll()` per ETL publish.

### Upload trigger

`ScanService` optionally injects `DiscrepancyStatusService`
(`@Optional()` — keeps `new ScanService()` unit tests and DB-integration specs
working) and, at the end of `upload()`, calls
`updateForPrecinct(dto.precinct_id, dto.db_results ?? null)` — the client's
compare step already fetched the current parquet results. `ScanModule` imports
`PrecinctModule` (which exports the service).

### `GET /api/precincts`

- New optional param `discrepancy?: 'YES' | 'NO'` (DTO-validated). SQL:
  `YES → d.has_discrepancy = true`, `NO → d.has_discrepancy = false`;
  AND-composed with existing filters; COUNT/page queries unchanged.
- FROM gains `LEFT JOIN precinct_discrepancy_status d`.
- `discrepancy` display from SQL: scanned AND electronic →
  `Yes` (has_discrepancy true) / `No` (false) / `No Data` (no row, i.e. not
  yet computed); otherwise `No Data`.
- `transmission_status` also becomes a SQL CASE from `has_electronic`.
- `PageEnrichmentService` is retired (deleted with its tests); per-page
  `qr_parsed` fetch + DuckDB subprocess removed from this endpoint. The
  detail page's live comparison is untouched.

### Frontend

- New "Discrepancy" button row below the Validation Status group:
  `ALL` (default) / `YES` / `NO` — single-select, mutually exclusive, ALL
  clears. Reuses `FilterButtonGroup` (gains `options` + `ariaLabel` props).
- Param `discrepancy=YES|NO`; composes (AND) with all existing filters.

## Semantics / trade-offs

- Values are as-of-last-recompute: upload upserts are immediate; publish
  recomputes are chunked background sweeps. Precincts not yet swept keep
  their last-known value; never-yet-computed scanned+electronic precincts
  display `No Data` until computed (short window after deploy/publish).
- `updateForPrecinct` with empty `dbResults` (parquet absent OR compare-time
  DuckDB failure) clears the row; state self-heals at the next publish sweep
  or upload.
- If the presence refresh fails, no recompute is triggered (listeners fire
  only on success), so discrepancy and presence tables never diverge.

## Out of scope

- Detail page (`/validate/[precinctId]`) live comparison and badge.
- Stored `scan_records.has_discrepancy` / upload flow semantics (untouched
  except for the additive persistence call).
