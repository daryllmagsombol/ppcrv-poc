# Changelog: Parse History Table & Last Updated Display

**Branch:** `feature/parse-history`  
**Date:** 2026-08-06  

## Summary

Added a `parse_history` PostgreSQL table that records every results.csv parse run with timestamp, SHA-256 hash, row count, and Redis cache version. The /results page now shows a "Last Updated" line derived from the latest successful parse record. This provides a permanent audit trail of every data ingestion.

---

## Backend Changes

### Files Added

| File | Purpose |
|------|---------|
| `src/modules/parse-history/parse-history.service.ts` | Creates `parse_history` table via `CREATE TABLE IF NOT EXISTS` on startup. Methods: `insertRecord`, `getLatestParse`, `getHistory`. |
| `src/modules/parse-history/parse-history.controller.ts` | `GET /api/last-updated` — returns latest successful parse timestamp, filename, hash, row count, and version. `GET /api/parse-history` — returns paginated parse history. |
| `src/modules/parse-history/parse-history.module.ts` | NestJS module registration |

### Files Modified

| File | Change |
|------|--------|
| `src/app.module.ts` | Registered `ParseHistoryModule` |
| `scripts/seed-redis.ts` | Added `crypto`, `Pool` (pg) imports. Accepts `CSV_PATH` env var. After version bump: streams CSV through `crypto.createHash('sha256')` and counts newlines in the same pass for row count, then inserts record into `parse_history` |

### Scripts Modified

| File | Change |
|------|--------|
| `scripts/run-aggregation-and-seed.sh` | Passes `$1` (CSV path) as `CSV_PATH` env var to seed-redis.ts |

### Database — New Table

```sql
CREATE TABLE IF NOT EXISTS parse_history (
  id              SERIAL PRIMARY KEY,
  filename        VARCHAR(500) NOT NULL,
  sha256_hash     VARCHAR(64) NOT NULL,
  csv_row_count   INTEGER,
  parsed_at       TIMESTAMPTZ DEFAULT NOW(),
  status          VARCHAR(20) NOT NULL DEFAULT 'SUCCESS',
  error_message   TEXT,
  etl_version     INTEGER
);
```

Table is auto-created by both `ParseHistoryService.onModuleInit()` (API server startup) and `seed-redis.ts`. The seed script can create it independently of a running API server.

## Frontend Changes

| File | Change |
|------|--------|
| `src/app/results/page.tsx` | Added `useEffect` on mount to `GET /api/last-updated`. Formats the ISO timestamp via `toLocaleString()` and renders "Last Updated: {date}" below the page title. |

## Verification

- `npx tsc --noEmit`: PASS
