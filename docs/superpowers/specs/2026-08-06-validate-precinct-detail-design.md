# Validate Precinct Detail Page

- **Date:** 2026-08-06
- **Status:** Approved

## Motivation

The `/validate` page currently displays precinct rows in a flat table with no click-through. Volunteers need a way to drill into a precinct to review scan discrepancy details for easy reference. If a precinct has not been scanned yet, the detail page prompts the volunteer to navigate to `/compare`.

## Design

### 1. New API Endpoint

**`GET /api/scan/precinct/:id/records`**

Returns precinct geography plus its scan_records (up to 2), with only the fields relevant for the detail view (no raw QR text or full parsed results).

**Response shape:**

```json
{
  "precinct_id": "10120012",
  "region": "REGION VII",
  "province": "CEBU",
  "municipality": "CEBU CITY",
  "barangay": "LAHUG",
  "scan_records": [
    {
      "id": 42,
      "scanned_by": "volunteer1",
      "scanned_at": "2025-05-12T08:30:00.000Z",
      "has_discrepancy": true,
      "discrepancy_details": [
        {
          "contest_code": "00800001",
          "contest_name": "Mayor",
          "candidate": "JOHN DOE",
          "qr_votes": 1500,
          "db_votes": 1495
        }
      ]
    }
  ]
}
```

**Service implementation** (`scan.service.ts`):

- Query `ref_precincts` for geography by `acm_id` — return 404 if not found
- Query `scan_records WHERE precinct_id = $1 ORDER BY scanned_at DESC` — select only `id, scanned_by, scanned_at, has_discrepancy, discrepancy_details`
- Map rows to the response shape

**Controller** (`scan.controller.ts`):

- Add `@Get('precinct/:id/records')` method
- Delegate to service method `getPrecinctRecords(id)`

**Error handling:**

| Case | Response |
|------|----------|
| Precinct not found in `ref_precincts` | 404 `{ message: "Precinct not found" }` |
| Precinct exists, no scan_records | 200 with empty `scan_records: []` |
| DB error | 500 (NestJS exception filter handles it) |

### 2. Frontend Detail Page

**Route:** `apps/web/src/app/validate/[precinctId]/page.tsx`

**Layout sections:**

1. **Precinct header** — precinct ID as title, geography breadcrumb (Region > Province > Municipality > Barangay)
2. **Back link** — `← Back to Precinct Validation` linking to `/validate`
3. **Loading state** — "Loading precinct details..." while fetching
4. **Error state** — if API returns error or precinct not found
5. **No records state** — "Precinct not scanned yet" message + "Go to Compare" button linking to `/compare`
6. **Scan records cards** — for each scan_record:
   - Card header: scan number, scanned by, scanned at (formatted)
   - If `has_discrepancy === false`: green "No discrepancies" badge
   - If `has_discrepancy === true`: discrepancy table with columns:
     | Contest | Candidate | QR Votes | DB Votes | Difference |
     - Difference column highlights positive (QR higher) in amber and negative (QR lower) in red

**Component structure:**

- Single `'use client'` page component — no separate component files (matches existing pattern for `/validate`)
- Client-side fetch from `GET /api/scan/precinct/${precinctId}/records`
- Uses same color palette (`#1B3A5C`, `#F8F6F0`, `#E8E5DE`) and font styles as the validate table

### 3. Validate Table — Clickable Rows

Modify the validate table to make rows clickable:

- Each row navigates to `/validate/[acm_id]` on click
- Add CSS: `cursor-pointer` and hover highlight (subtle background shift)
- Handle even/odd row styling programmatically (not `even:bg-*`)
- Add `tabIndex={0}`, `role="link"`, and `onKeyDown` for keyboard accessibility

**State matrix per row:**

| validation_status | Scan records | Detail page behavior |
|-------------------|-------------|---------------------|
| `No` | 0 records | "Precinct not scanned yet" + /compare button |
| `Partial` | 1 record | Shows that one scan's discrepancy details |
| `Yes` | 2 records | Shows both scans' discrepancy details |

### 4. Files Changed / Created

**New files:**

| File | Purpose |
|------|---------|
| `apps/web/src/app/validate/[precinctId]/page.tsx` | Detail page component |

**Modified files:**

| File | Change |
|------|--------|
| `apps/api/src/modules/scan/scan.service.ts` | Add `getPrecinctRecords(precinctId)` method |
| `apps/api/src/modules/scan/scan.controller.ts` | Add `@Get('precinct/:id/records')` endpoint |
| `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts` | Unit tests for `getPrecinctRecords` |
| `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts` | Integration test for new endpoint |
| `apps/web/src/app/validate/page.tsx` | Make table rows clickable |

### 5. Testing

**Backend:**

- Unit tests in `scan.service.unit.spec.ts` — mock-based, covers: 404, empty records, discrepancy data, null fields, multiple records ordering
- Integration tests in `scan.controller.spec.ts` — uses `itDb()` pattern (silent skip when no DB)

**Frontend:**

- Per AGENTS.md, `apps/web/**` is excluded from Sonar coverage — no frontend tests required

### 6. Edge Cases

1. **Precinct ID with special characters:** precinct_id is `VARCHAR(20)` — URL-encode via `encodeURIComponent` on frontend, sanitized via PostgreSQL parameterized query on backend
2. **Very large discrepancy_details:** Could be many candidates — the frontend table is scrollable; pagination is unnecessary for at most 2 records
3. **Missing geography:** If `ref_precincts` has null geo fields, display "—" or omit the breadcrumb segment
4. **Deleted precinct:** API returns 404, frontend shows "Precinct not found" error state
