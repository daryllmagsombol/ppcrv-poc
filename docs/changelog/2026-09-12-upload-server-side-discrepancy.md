# 2026-09-12 — scan upload recomputes the persisted discrepancy server-side

- The ER Scanner flow (`/qr-scanner`) uploads with an empty `db_results`
  payload; the upload path previously interpreted that as "no Parquet data"
  and deleted the precinct's `precinct_discrepancy_status` row, so the
  Validate page showed `No Data` (and the YES/NO filters matched nothing)
  until the next Parquet-signature sweep repopulated it.
- The post-commit refresh in `ScanService.upload` now calls
  `DiscrepancyStatusService.refreshForPrecinct(precinct_id)`, which
  recomputes the flag entirely server-side from the stored scan records
  (latest 2) and the current Parquet results via the chunked recompute
  path. The row is upserted immediately on every upload.
- Client-supplied `db_results` are still stored with the scan record for
  audit, but no longer drive the persisted discrepancy flag (previously the
  compare flow's payload was trusted verbatim).
- `DiscrepancyStatusService.updateForPrecinct` was removed; the row is now
  deleted only by the background sweep when a precinct loses Parquet data.
- Tests: `discrepancy-status.service.unit.spec.ts` and
  `scan.service.unit.spec.ts` updated for `refreshForPrecinct` (server-side
  recompute, latest-2 scoping, never-rejects, warning-only failure).
