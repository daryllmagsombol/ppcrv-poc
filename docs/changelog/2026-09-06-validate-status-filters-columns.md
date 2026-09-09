# 2026-09-06 — /validate multi-select status filters + new columns

- Replaced the Validation Status dropdown with a multi-select button group:
  ALL (default), PARTIAL SCANNED, COMPLETE SCANNED, WITH ELECTRONIC DATA,
  NO ELECTRONIC DATA, NO DATA. Multiple selections union; ALL clears.
  NO DATA is mutually exclusive with the other four: selecting it clears
  them, and selecting any of them clears NO DATA (No Data means no scan
  records and no Parquet, so combinations would be empty or redundant).
  WITH ELECTRONIC DATA and NO ELECTRONIC DATA are also mutually exclusive
  (their union would equal ALL); selecting either replaces the other.
- Renamed the Status column to Scan Status with labels None / Partial /
  Complete (API codes unchanged: No / Partial / Yes).
- Added Transmission Status (Complete when the precinct has Parquet data,
  else No Data) backed by the lazily-refreshed `precinct_parquet_status`
  table — one DuckDB DISTINCT query per Parquet publish.
- Added a live Discrepancy column (Yes / No / No Data) computed per page by
  comparing `scan_records.qr_parsed` against batched Parquet results; the
  stored `scan_records.has_discrepancy` is no longer used for display.
- API: `validation_status` now accepts a comma-separated multi-select;
  values OR within their group (scan-count statuses NONE/PARTIAL/COMPLETE;
  electronic statuses WITH/NO_ELECTRONIC) and the groups intersect:
  PARTIAL + WITH_ELECTRONIC = 1 scan with Parquet data (previously this was
  a flat union that also included unscanned precincts with Parquet data);
  rows carry `scan_count`, `has_electronic`, `transmission_status`,
  `discrepancy`.
