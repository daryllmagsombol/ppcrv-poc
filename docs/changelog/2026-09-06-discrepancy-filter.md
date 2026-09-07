# 2026-09-06 — /validate discrepancy filter + persisted discrepancy status

- Added a Discrepancy filter row (ALL / YES / NO, single-select) to /validate,
  AND-composed with the existing filters. Selecting the NO DATA status filter
  resets the Discrepancy row to ALL (no discrepancies exist without data).
- Discrepancy values moved from per-page live computation to the persisted
  `precinct_discrepancy_status` table (absence = No Data): refreshed
  immediately on scan upload and by a background chunked sweep when the
  Parquet data changes (last-known values retained for unswept precincts).
- `GET /api/precincts` gains `discrepancy=YES|NO`; the per-page DuckDB
  subprocess on this endpoint is gone (display is a SQL CASE).
- The detail page's live comparison is unchanged.
