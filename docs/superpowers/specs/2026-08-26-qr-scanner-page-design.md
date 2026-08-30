# Design: `/qr-scanner` page (ER Scanner)

Date: 2026-08-26
Status: Approved (pending implementation)

## Summary

Add a volunteer-only `/qr-scanner` page ("ER Scanner" — Election Returns) that reuses the same QR scanning flow as `/compare`, but displays only the parsed scanned QR data with no DB comparison, and saves scan records via the existing upload endpoint.

## Decisions made

1. **Parsed display via new API endpoint** — a new parse-only endpoint returns structured contest data (candidate names resolved from position numbers) without querying DuckDB. Chosen over reusing `/scan/compare` (wasteful DB call) and over raw-text display (no structured tables).
2. **Uploads reuse existing `POST /scan/upload` unchanged** — qr-scanner uploads count toward the 2-scan validation limit, set `ref_precincts.validation_status` to `Partial`/`Yes`, and return 409 once 2 scans exist, identical to `/compare`.
3. **QR scanner subsystem moves to shared location** — moved from `apps/web/src/app/compare/components/qr-scanner/` to `apps/web/src/components/qr-scanner/`; both pages import from there.
4. Back-navigation after done/uploaded → `/validate` (same as compare).
5. Nav label: "ER Scanner".
6. Un-detectable precinct behaves identically to compare (uploads whatever was detected; server-side behavior unchanged).

## Changes

### API (`apps/api/src/modules/scan/`)

- New `dto/scan-parse.dto.ts`: identical shape to `ScanCompareDto` (`precinct_id`, optional `qr_raw_1..3`).
- New `ScanService.parse(dto)` — subset of `compare()`:
  - Auto-detect precinct from metadata QR (`extractPrecinctFromQr`), fallback `'unknown'` + warning.
  - `parseQrData()` (VCM format A/B, JSON fallback, RAW entry).
  - `resolveQrPositions()` — resolve "Position X" → candidate names from `ref_candidates`.
  - Metadata QR parse → `qr_metadata`.
  - Best-effort geography lookup from `ref_precincts`.
  - **No** DuckDB/Parquet query, no discrepancy computation.
  - Returns `{ precinct_id, region?, province?, municipality?, barangay?, pollplace?, qr_parsed, qr_metadata, warning? }`.
- `ScanController`: `POST /api/scan/parse`. Authenticated (no `@Public()`); no role restriction (matches other scan endpoints).

### Web shared components

- Move `app/compare/components/qr-scanner/**` (7 files: `index.tsx`, `state-machine.ts`, `use-camera.ts`, `use-qr-decoder.ts`, `decoders/`, `geometry.ts`, `qr-overlay.tsx`) → `src/components/qr-scanner/`.
- Extract `classifyQr`, receipt-set constants, `isScanComplete` from `compare/page.tsx` into `src/components/qr-scanner/classify.ts`; both pages import it.
- New `src/components/scanned-qr-data-view.tsx`: single-column view mirroring the "Scanned QR Data" side of `ComparisonView`:
  - Header card (precinct id + geography line).
  - Report metadata card (hashes, turnout, VCM type).
  - RAW unparsed-QR warning block.
  - Contest tables (Candidate / Votes) — `ContestTable` extracted here for reuse by this view only; `ComparisonView` is left untouched.
  - "Upload & Save" button with uploading/disabled state.
- Update `compare/page.tsx` imports to the new shared locations.

### Web page `apps/web/src/app/qr-scanner/page.tsx`

- `'use client'`, default export wrapped in `<Suspense>` (same pattern as compare).
- Stages: `idle | scanning | parsing | done | uploaded | error` (parsing replaces comparing).
- Idle screen copy describes verifying election-return QR capture without comparison.
- Scan flow identical to compare: classify into NATIONAL / PARTY LIST / LOCAL / Metadata slots, confirm/reject each capture, completion when Metadata + one receipt set captured.
- On complete: `POST {API_URL}/scan/parse` → render `ScannedQrDataView`.
- Upload: `POST {API_URL}/scan/upload` with:
  - `precinct_id` from parse result,
  - `qr_raw_1..3` from captured values in order,
  - `qr_parsed` from parse result,
  - `db_results: []` (blank — no comparison),
  - `has_discrepancy: false`,
  - `discrepancy_details: []`,
  - `scanned_by: 'Volunteer'`.
- Uploaded confirmation shows Partial/validation-complete messaging identical to compare.
- Error states identical to compare (camera-permission and HTTPS troubleshooting lists, `role="alert"`).
- Done/uploaded screens link back to `/validate`.

### Navigation & route protection

- `apps/web/src/app/app-header.tsx`: add `{ href: '/qr-scanner', label: 'ER Scanner' }` inside the volunteer-only block of `getNavItems`.
- `apps/web/src/middleware.ts`: add `/qr-scanner` to `PROTECTED`, to the volunteer-only redirect check (ADMIN hitting it → `/user-management`), and to the `matcher` array.

### Tests & docs

- Extend `apps/api/src/modules/scan/__tests__/scan.service.spec.ts`: parse-only path (precinct detection, VCM parsing, position resolution, no Parquet query).
- Extend scan controller spec for `POST /api/scan/parse`.
- No web tests (frontend excluded from coverage per AGENTS.md).
- Update `docs/web.md` §4 (endpoint table, page list) and `docs/api.md` §4 (ScanController table).

## Out of scope

- Any change to `/scan/upload` behavior or validation workflow.
- Any change to `/compare` behavior beyond import paths.
