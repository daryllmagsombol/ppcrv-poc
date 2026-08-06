# Changelog: Validate Precinct Detail Page

**Branch:** `feature/validation-details`  
**Date:** 2026-08-06

## Summary

Added a precinct detail page at `/validate/[precinctId]` showing scan_records discrepancy details. Made the validate table rows clickable to navigate to the detail view.

---

## Backend Changes

### Scan Module

| File | Change |
|------|--------|
| `scan.service.ts` | New `getPrecinctRecords(precinctId)` method — queries `ref_precincts` for geography and `scan_records` for the precinct's scan data |
| `scan.controller.ts` | New `GET /api/scan/precinct/:id/records` endpoint |
| `__tests__/scan.service.unit.spec.ts` | 5 new unit tests: 404, empty records, discrepancy data, null fields, ordering |
| `__tests__/scan.controller.spec.ts` | 2 new integration tests (itDb pattern) |

### New Endpoint

**`GET /api/scan/precinct/:id/records`**

```json
{
  "precinct_id": "01010001",
  "region": "...",
  "province": "...",
  "municipality": "...",
  "barangay": "...",
  "scan_records": [
    {
      "id": 42,
      "scanned_by": "volunteer1",
      "scanned_at": "2025-05-12T08:30:00.000Z",
      "has_discrepancy": true,
      "discrepancy_details": [...]
    }
  ]
}
```

Returns 404 if precinct not found in `ref_precincts`.

---

## Frontend Changes

### `/validate/[precinctId]` — New Detail Page

- Displays precinct header with geography breadcrumb
- **No records state:** "Precinct not scanned yet" + "Go to Compare" button linking to `/compare`
- **Has records:** scan record cards with discrepancy tables (Contest, Candidate, QR Votes, DB Votes, Diff)
- Diff column colored: amber for QR-higher, red for QR-lower
- Loading and error states

### `/validate` — Clickable Table Rows

- Table rows are now clickable — navigate to `/validate/[acm_id]` on click or Enter key
- Keyboard accessible (`tabIndex`, `role="link"`, `onKeyDown`)
- Hover highlight with `#D0CCC0` background

---

## Verification

- `pnpm run --filter=api jest`: 234 tests pass
- Scan module coverage: 94.9% statements (>80% target)
- `pnpm run --filter=web build`: PASS
