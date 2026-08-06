# Validate Precinct Detail Page — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a precinct detail page at `/validate/[precinctId]` showing scan_records discrepancy details, with clickable rows on the validate table.

**Architecture:** A new NestJS `GET /api/scan/precinct/:id/records` endpoint returns precinct geography + scan_records (up to 2). A new Next.js App Router page at `/validate/[precinctId]` fetches and renders them. Validate table rows become clickable.

**Tech Stack:** NestJS (raw PostgreSQL via `pg` pool), Next.js 15.5 App Router (client component), Jest

## Global Constraints

- Target: >80% line coverage for backend
- Follow existing code patterns (no ORM, raw SQL, `itDb()` pattern for integration tests)
- Use `Number.parseInt()` not global `parseInt()`
- Frontend excluded from Sonar coverage per AGENTS.md

---

### Task 1: Add `getPrecinctRecords` to ScanService (backend)

**Files:**
- Modify: `apps/api/src/modules/scan/scan.service.ts` (add method after `getPrecinctStatus`)

**Interfaces:**
- Produces: `getPrecinctRecords(precinctId: string): Promise<PrecinctRecordsResult>`
- Return type: `{ precinct_id, region, province, municipality, barangay, scan_records: ScanRecordDetail[] }`
- `ScanRecordDetail`: `{ id, scanned_by, scanned_at, has_discrepancy, discrepancy_details }`

- [ ] Add import for NotFoundException
- [ ] Add `getPrecinctRecords` method to ScanService
- [ ] Run typecheck: `cd apps/api && npx tsc --noEmit`

---

### Task 2: Unit tests for `getPrecinctRecords`

**Files:**
- Modify: `apps/api/src/modules/scan/__tests__/scan.service.unit.spec.ts` (add describe block)

- [ ] Add 5 unit tests covering: 404 unknown precinct, empty scans, discrepancy data, null fields, ordering
- [ ] Run tests: `cd apps/api && npx jest --testPathPattern="scan.service.unit" --no-coverage`

---

### Task 3: Add `GET precinct/:id/records` endpoint to ScanController

**Files:**
- Modify: `apps/api/src/modules/scan/scan.controller.ts`

- [ ] Add `@Get('precinct/:id/records')` endpoint method
- [ ] Run typecheck: `cd apps/api && npx tsc --noEmit`

---

### Task 4: Controller integration test for new endpoint

**Files:**
- Modify: `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts`

- [ ] Add `describe('GET /api/scan/precinct/:id/records')` with 2 `itDb()` tests
- [ ] Run tests: `cd apps/api && npx jest --testPathPattern="scan.controller" --no-coverage`

---

### Task 5: Create precinct detail page at `/validate/[precinctId]/page.tsx`

**Files:**
- Create: `apps/web/src/app/validate/[precinctId]/page.tsx`

- [ ] Create page with all states: loading, error, empty, records with discrepancy table
- [ ] Verify build: `cd apps/web && npx next build 2>&1 | tail -20`

---

### Task 6: Make validate table rows clickable

**Files:**
- Modify: `apps/web/src/app/validate/page.tsx`

- [ ] Replace `<tr>` with clickable rows using `onClick`, `tabIndex`, `role="link"`, `onKeyDown`
- [ ] Programmatic even/odd styling (removing `even:bg-*`)
- [ ] Verify build: `cd apps/web && npx next build 2>&1 | tail -20`

---

### Task 7: Final verification

- [ ] Run all backend tests: `cd apps/api && npx jest --no-coverage`
- [ ] Run backend coverage: `cd apps/api && npx jest --coverage --coveragePathIgnorePatterns="main.ts|app.module.ts" 2>&1 | tail -20`
- [ ] Commit
