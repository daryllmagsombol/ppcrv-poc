# Changelog: Precinct Validation Status

**Branch:** `feature/poc-qr-precinct-validation-status`  
**Date:** 2026-07-22

## Summary

Added an `is_validated` column to the `ref_precincts` table and a new UI page (`/validate`) for browsing precinct validation status with cascading geography filters.

---

## Database Changes

### `ref_precincts` — New Column

| Column | Type | Default | Description |
|---|---|---|---|
| `is_validated` | `BOOLEAN` | `FALSE` | Tracks whether a precinct has been validated |

**Migration note:** Since `load_ref_data.py` uses `CREATE TABLE IF NOT EXISTS`, existing databases will **not** gain this column automatically. Either:

- Run `python3 load_ref_data.py --fresh` to drop and recreate (destroys existing data), or
- Run manually: `ALTER TABLE ref_precincts ADD COLUMN IF NOT EXISTS is_validated BOOLEAN DEFAULT FALSE;`

---

## Backend — New Precinct Module

### Files Added

| File | Purpose |
|---|---|
| `apps/api/src/modules/precinct/precinct.module.ts` | NestJS module registration |
| `apps/api/src/modules/precinct/precinct.controller.ts` | `GET /api/precincts` endpoint |
| `apps/api/src/modules/precinct/precinct.service.ts` | Dynamic PostgreSQL queries against `ref_precincts` |
| `apps/api/src/modules/precinct/dto/precinct-query.dto.ts` | Query parameter validation |

### API Endpoint

```
GET /api/precincts
```

**Query Parameters:**

| Param | Type | Required | Description |
|---|---|---|---|
| `reg` | string | No | Filter by region name |
| `prv` | string | No | Filter by province name |
| `mun` | string | No | Filter by municipality name |
| `brgy` | string | No | Filter by barangay name |
| `is_validated` | `'true'` \| `'false'` | No | Filter by validation status |
| `page` | number | No | Page number (default: 1) |
| `limit` | number | No | Rows per page (default: 50) |

**Response:**

```json
{
  "rows": [
    {
      "acm_id": "...",
      "reg_name": "...",
      "prv_name": "...",
      "mun_name": "...",
      "brgy_name": "...",
      "pollplace": "...",
      "clustered_prec": "...",
      "registered_voters": 123,
      "is_validated": false
    }
  ],
  "total": 93000,
  "page": 1,
  "limit": 50,
  "totalPages": 1860
}
```

### Files Modified

| File | Change |
|---|---|
| `apps/api/src/app.module.ts` | Registered `PrecinctModule` in imports |
| `apps/etl/scripts/load_ref_data.py` | Added `is_validated BOOLEAN DEFAULT FALSE` to `ref_precincts` CREATE TABLE |
| `docs/superpowers/plans/2026-07-09-etl-local-testing.md` | Updated CREATE TABLE snippet for consistency |

---

## Frontend — Validate Page

### Files Added

| File | Purpose |
|---|---|
| `apps/web/src/app/validate/page.tsx` | Precinct validation browser page |

### Features

- **Cascading geography filters:** Region → Province → Municipality → Barangay
- **Validation status filter:** Toggle between All, Not Validated, and Validated
- **Paginated table:** 50 rows per page with Previous/Next controls
- **Loading overlay:** Stale data stays visible with a translucent overlay during fetch (no layout flash)
- **Green/Red badges:** "Yes" (green) / "No" (red) indicators for validation status
- **No nav link:** Accessible only via URL (`/validate`), not listed in the main navigation bar

### UI Pattern

Follows the same conventions as `/results`:
- Same Tailwind design tokens (ink, ballot, field, etc.)
- Same client-side `fetch()` with `AbortController` pattern
- Same table styling (border accents, alternating row colors)
- Reuses existing `/api/regions`, `/api/regions/:reg/provinces`, etc. endpoints for dropdown data

---

## Verification

- Backend TypeScript compilation: **PASS** (`npx tsc --noEmit`)
- Frontend TypeScript compilation: **PASS** (`npx tsc --noEmit`)
