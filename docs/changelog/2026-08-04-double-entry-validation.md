# Changelog: Double-Entry QR Validation

**Branch:** `feature/two-pass-verification`  
**Date:** 2026-08-04

## Summary

Renamed `is_validated` → `validation_status` with ternary states (No / Partial / Yes) to support the two-volunteer double-entry validation flow. Added precinct search and updated the scan upload to enforce exactly 2 scans per precinct.

---

## Database Changes

### `ref_precincts` — Column Rename

| Old | New | Type | Default |
|-----|-----|------|---------|
| `is_validated` | `validation_status` | `VARCHAR(20)` | `'No'` |

Values: `'No'` (no scans), `'Partial'` (1 scan), `'Yes'` (2 scans).

Auto-migration: `scan.service.ts` `onModuleInit` renames the column on startup.

---

## Backend Changes

### Precinct Module

| File | Change |
|------|--------|
| `dto/precinct-query.dto.ts` | `is_validated` → `validation_status`, values `'No'` / `'Partial'` / `'Yes'` |
| `precinct.service.ts` | Column rename, string-based ternary filtering |
| New: `search` param | ILIKE search on `acm_id` for partial precinct ID matching |

### Scan Module

| File | Change |
|------|--------|
| `scan.service.ts` | `upload()` enforces max 2 scans, updates `validation_status` on save. New `getPrecinctStatus()` method. |
| `scan.controller.ts` | New `GET /api/scan/precinct-status/:id` endpoint |

---

## Frontend Changes

### `/validate` page

- Ternary status badges: red "Not Scanned" / amber "Partial" / green "Validated"
- Updated filter buttons to match: All, Not Scanned, Partial, Validated
- Added precinct ID search input with 300ms debounce

### `/compare` page

- Reads `?precinct=` query param to show precinct context
- Upload response surfaces `validation_status` and `scan_count`
- Status feedback: "1 of 2 scans recorded" / "Both scans — complete"
- "← Back to Precinct Validation" link

---

## Verification

- `pnpm run --filter=web build`: PASS
- `pnpm run --filter=api build`: PASS
