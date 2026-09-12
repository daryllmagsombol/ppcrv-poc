# Design: Volunteer Latest-2 Scan Guard

**Date:** 2026-09-11
**Status:** Approved (brainstorming session, 2026-09-11)

## Problem

Users with the Volunteer role can scan and save QR codes for the same precinct
without limit. `POST /api/scan/upload` (`apps/api/src/modules/scan/scan.service.ts:245-293`)
accepts any number of scans per precinct with no duplicate or per-user check.
The web `/qr-scanner` page additionally hardcodes `scanned_by: 'Volunteer'`
(`apps/web/src/app/(main)/qr-scanner/page.tsx:143`), so scan records carry no
real user identity.

## Goal

The latest 2 scan records of any precinct must always have been scanned by
2 **different** volunteers.

- A volunteer may **not** upload/save a scan for a precinct if one of that
  precinct's latest 2 existing scan records was scanned by the same user.
- A **third** volunteer may still scan: if the latest 2 are (V1, V2), a scan by
  V3 is allowed and the latest 2 become (V2, V3). The invariant only demands
  the latest 2 differ from each other — precincts are not locked to exactly
  their 2 most recent scans forever.
- On rejection, the user is told to pass the QR codes to another volunteer for
  the second scan.

## Non-Goals

- No frontend pre-check before scanning starts (fast-follow option, see
  "Future work").
- No retroactive repair of legacy scan records.
- No changes to `/api/scan/compare`, `/api/scan/parse`, or the `/compare` page
  (read-only, no upload path).

## Design

### 1. Identity comes from the session, not the client

- `ScanController.upload` gains `@Req()` and passes the authenticated user's
  username from `req.user` (the `SafeUser` attached by the global
  `JwtAuthGuard`, `apps/api/src/modules/auth/jwt-auth.guard.ts:43`) into the
  service — same pattern as `users.controller.ts:41`.
- The `scanned_by` field stays in `ScanUploadDto` (global
  `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` would
  reject old callers if it were removed) but is **ignored** by the service:
  `scanned_by` is always stamped server-side from the authenticated session.

### 2. Upload-time invariant check (transactional)

`ScanService.upload()` wraps its work in one Postgres transaction:

1. `SELECT pg_advisory_xact_lock(hashtext($precinct_id))` — serializes
   concurrent uploads of the same precinct so two racing uploads cannot both
   pass the latest-2 check (no ORM / raw `pg.Pool`, so advisory locks are the
   lightweight serialization primitive; session-scoped `xact` locks
   self-release on commit/rollback).
2. `SELECT scanned_by FROM scan_records WHERE precinct_id = $1
   ORDER BY scanned_at DESC, id DESC LIMIT 2` — same ordering as
   `getPrecinctRecords` (`scan.service.ts:345-353`).
3. If any row's `scanned_by` equals the requesting username →
   `ConflictException` (HTTP 409) with the message:
   *"This precinct was already scanned by you. Pass the QR codes to another
   volunteer for the second scan."* Transaction rolls back; nothing is saved.
4. Otherwise INSERT with `scanned_by = <authenticated username>`, then commit.
   The existing `scan_count` / `validation_status` response and the
   `DiscrepancyStatusService.updateForPrecinct` call are unchanged.

### 3. Legacy rows

Existing records have `scanned_by = 'Volunteer'` (hardcoded) or `NULL`. They
are treated as **no owner** — they never match a real username and never block
a scan. Only records saved after this change (stamped with real usernames)
participate in the latest-2 rule.

Known edge: a real account literally named `Volunteer` would collide with
legacy rows (the username charset `[a-zA-Z0-9_.-]` permits it).
TODO: confirm — could not determine from source whether such a username
exists. If it does, the fix is to match on user id instead of username.

### 4. Web `/qr-scanner`

- Remove the hardcoded `scanned_by: 'Volunteer'` from the upload body
  (`qr-scanner/page.tsx:143`).
- The existing upload error path (`qr-scanner/page.tsx:146-148`) already
  surfaces `errData.message` from the API response, so the 409's friendly
  message renders in the error stage unchanged. No other UI change.

### 5. Error handling

- Rejection: 409 `ConflictException` with the friendly message; Nest's default
  `{ statusCode, message, error }` shape (no custom filters in this codebase).
- Transaction rollback guarantees no partial write on any failure path.
- Advisory lock is `xact`-scoped: released on commit or rollback even on error.

## Docs

- `docs/api.md` §4 — scan-upload row: document session-derived `scanned_by`,
  the 409 duplicate-volunteer rejection, and the advisory-lock serialization.
- `docs/web.md` §4.2 — note that `/qr-scanner` no longer sends `scanned_by`.

## Tests

Per root `AGENTS.md`: mock `pg` at module top, instantiate services directly;
controller tests via `Test.createTestingModule` with `useValue` mocks.

- Update `scan.service.spec.ts`, `scan.service.unit.spec.ts`,
  `scan.controller.spec.ts` for the new `upload` signature.
- New cases:
  - Block: requester's username appears in the latest 2 → 409, nothing inserted.
  - Allow: requester not in latest 2 (the V3 case) → insert proceeds.
  - Legacy rows (`'Volunteer'`/`NULL`) never block.
  - Transaction: BEGIN + advisory lock issued; commit on success; rollback on
    rejection; client released in all paths.
  - Message text contains "another volunteer".
- Optional `itDb()` integration test using a precinct id from
  `sample-csv/precincts.csv`, silently skipped when Postgres is unavailable
  (per AGENTS.md integration-test pattern).
- The `/sample-csv` fixtures are ETL data; they are only needed for the
  optional integration probe, not the mock-based unit tests.

## Future work

- Frontend pre-check: `/qr-scanner` could probe the precinct's latest-2
  records before letting the volunteer start scanning, so they are told
  up-front instead of after scanning. The backend rule remains the source of
  truth either way.
- If username-collision (§3 edge) matters, migrate `scanned_by` to a user id
  with a username join for display.
