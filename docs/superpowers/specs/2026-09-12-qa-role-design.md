# Design: Add 'QA' Role to User Management

**Date:** 2026-09-12
**Status:** Approved (pending spec review)

## Goal

Add a third user role, `QA`, selectable by Admins in the User Management page. QA users can access only:

- Analytics page (`/analytics`) — public, no change needed
- Validate page (`/validate`, `/validate/[precinctId]`)
- Compare page (`/compare`)
- ER Dashboard (`/er-dashboard`)

QA users cannot access QR Scanner, User Management, ETL Dashboard, or scan upload/parse APIs.

## Decisions (confirmed with user)

1. **Scan uploads restricted:** `POST /api/scan/upload` and `POST /api/scan/parse` become `@Roles(VOLUNTEER)`. QA (and unauthenticated) excluded. `scan/compare` and `scan/precinct/:id/records` remain any-authenticated (needed by Compare and Validate pages).
2. **Admin stays excluded from ER Dashboard:** widened to `@Roles(VOLUNTEER, QA)` only. No behavior change for Admins.
3. **QA role home:** `/validate` (same as Volunteers today).

## Approach

Role-aware extension following existing patterns (Option A). No permissions refactor; the `RolesGuard` membership check (`required.includes(user.role)`) already supports multi-role `@Roles(...)`. The only structural rework is the frontend middleware/nav, which changes from an admin/non-admin binary to explicit per-role page sets.

## Changes

### Backend

1. **`apps/api/src/modules/auth/auth.types.ts`** — add `QA = 'QA'` to `UserRole` enum.
2. **`apps/api/src/modules/users/users.service.ts`** —
   - DDL CHECK constraint: `role IN ('ADMIN','VOLUNTEER','QA')`.
   - Add idempotent boot-time `ALTER TABLE users` to replace the CHECK constraint on existing databases (`CREATE TABLE IF NOT EXISTS` does not alter existing tables). Wrapped in try/catch so a missing constraint or already-migrated DB does not block startup.
3. **`apps/api/src/modules/users/dto/create-user.dto.ts`** — `@IsIn(['ADMIN','VOLUNTEER','QA'])`, type `role?: 'ADMIN' | 'VOLUNTEER' | 'QA'`.
4. **`apps/api/src/modules/er-dashboard/er-dashboard.controller.ts`** — `@Roles(UserRole.VOLUNTEER)` → `@Roles(UserRole.VOLUNTEER, UserRole.QA)`.
5. **`apps/api/src/modules/scan/scan.controller.ts`** — add `@Roles(UserRole.VOLUNTEER)` to `scan/upload` and `scan/parse` handlers.

No change: Analytics/Results/Precincts controllers (public), Users/Etl/Parse-History controllers (ADMIN-only, correctly blocks QA).

### Frontend

6. **`apps/web/src/lib/api.ts`** — add `QA = 'QA'` to `WebUserRole`.
7. **`apps/web/src/app/(main)/user-management/page.tsx`** — add `<option value={WebUserRole.QA}>QA</option>` to the role select.
8. **`apps/web/src/middleware.ts`** — role-aware rules:
   - `roleHome()`: ADMIN → `/user-management`; everything else (incl. QA) → `/validate`.
   - Admin-only pages (`/user-management`, `/etl-dashboard`): non-ADMIN → `/validate` (QA blocked, unchanged for Volunteers).
   - Volunteer/QA pages (`/validate`, `/compare`, `/er-dashboard`): allowed for VOLUNTEER and QA; ADMIN → `/user-management`.
   - Volunteer-only (`/qr-scanner`): allowed for VOLUNTEER only; QA → `/validate`; ADMIN → `/user-management`.
9. **`apps/web/src/app/(main)/app-header.tsx`** — add `isQA` flag; QA nav: Validate, Compare, ER Dashboard (Analytics/Results are public for all roles). No QR Scanner, no admin links.
10. **`apps/web/src/app/(main)/login/page.tsx`** — no change needed: `safeNext` blocks non-admins from `/user-management`, `roleHome` behavior covered by middleware logic; QA falls into the non-admin path.

### Tests (per AGENTS.md conventions)

- `apps/api/src/modules/auth/__tests__/jwt-auth.guard.spec.ts` — QA role accept/reject cases for `RolesGuard` membership semantics.
- `apps/api/src/modules/users/__tests__/users.service.spec.ts` — create user with role `QA`.
- Controller spec coverage for the new `@Roles` metadata on scan upload/parse and er-dashboard (extend existing specs).
- Run lint, typecheck, and full test suite; verify no regressions.

### Docs

- Update `docs/web.md` and `docs/api.md` role/permission descriptions, including the previously undocumented ER Dashboard module and its `@Roles(VOLUNTEER, QA)` requirement, and the DB CHECK constraint change.

## Error handling

- Invalid role in create-user payload → 400 via DTO `@IsIn` validation (existing pattern).
- QA user hitting a blocked API → 403 `Insufficient role` (existing `RolesGuard` behavior).
- QA user navigating to a blocked page → middleware redirect to `/validate` (existing redirect pattern).
- ALTER TABLE failure at boot → logged, startup continues (constraint mismatch would only affect legacy DBs; new DDL covers fresh installs).

## Data / migration notes

- No existing QA users, so no data migration. Only the CHECK constraint alteration for existing databases.
- JWT `role` claim is informational; `RolesGuard` uses the DB-loaded role, so role changes take effect immediately. The `pprcv_session` cookie may be stale until next login (UX-only, pre-existing behavior — out of scope).

## Out of scope

- Permissions refactor or DB-driven roles (rejected: larger blast radius, no current need).
- Granting Admin access to ER Dashboard.
- Frontend test framework (none exists; web app excluded from Sonar coverage per AGENTS.md).
