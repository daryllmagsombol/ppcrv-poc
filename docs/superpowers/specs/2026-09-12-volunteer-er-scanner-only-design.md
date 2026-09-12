# Design: Restrict Volunteer Role to ER Scanner Only

Date: 2026-09-12
Status: Approved (approach B — declarative role-route table)

## Goal

Users with the `VOLUNTEER` role can only access the ER Scanner page (`/qr-scanner`).
Volunteers lose access to `/validate`, `/compare`, and `/er-dashboard`.
`ADMIN` and `QA` behavior is unchanged. QA keeps Validate, Compare, ER Dashboard
(no ER Scanner). Volunteers land on `/qr-scanner` at login.

## Current behavior (verified in source)

- Middleware `apps/web/src/middleware.ts` chains 5 role-specific redirect rules;
  `VOLUNTEER_HOME = '/validate'`.
- `apps/web/src/app/(main)/login/page.tsx` `roleHome()` → `/validate` for non-admin.
- Nav `apps/web/src/app/(main)/app-header.tsx` `getNavItems()` shows Volunteers
  Validate, Compare, ER Dashboard, ER Scanner.
- API `er-dashboard.controller.ts` is class-annotated `@Roles(VOLUNTEER, QA)`.
- API `scan.controller.ts` upload/parse are `@Roles(VOLUNTEER)` — unchanged.
- Results (`/results`) and Analytics (`/analytics`) are public, unaffected.

## Approach B — declarative role→routes table

Replace the middleware's role-specific rule chain with one generic mechanism:

```ts
const ROLE_HOME: Record<string, string> = {
  ADMIN: '/user-management',
  QA: '/validate',
  VOLUNTEER: '/qr-scanner',
};

const ROLE_ALLOWED: Record<string, string[]> = {
  ADMIN: ['/user-management', '/etl-dashboard'],
  QA: ['/validate', '/compare', '/er-dashboard'],
  VOLUNTEER: ['/qr-scanner'],
};
```

Middleware logic (all redirects keep `Cache-Control: no-store, max-age=0`):

1. Session cookie parse (unchanged).
2. Authenticated hitting `/login` → redirect to `ROLE_HOME[role]`.
3. Unauthenticated hitting a protected route → `/login?next=…` (unchanged list).
4. Authenticated hitting a route **not in** `ROLE_ALLOWED[role]` and **not
   public** → redirect to `ROLE_HOME[role]`.
5. Public routes (`/results`, `/analytics`) stay open to all authenticated roles.

This one rule subsumes today's rules 3, 4, and 5 (admin-only bounce, staff-tool
bounce, QA-vs-qr-scanner bounce) and enforces the new Volunteer restriction.

## File changes

1. **`apps/web/src/middleware.ts`** — rewrite per above. Net effect:
   - Volunteer → `/validate|/compare|/er-dashboard` redirects to `/qr-scanner` (new).
   - Volunteer hitting admin routes → `/qr-scanner` (was `/validate`).
   - QA hitting `/qr-scanner` → `/validate` (same, now table-driven).
   - ADMIN hitting any staff tool → `/user-management` (same).
   - Login redirect uses `ROLE_HOME` (VOLUNTEER now lands on `/qr-scanner`).
2. **`apps/web/src/app/(main)/login/page.tsx`** — `roleHome()`: VOLUNTEER →
   `/qr-scanner`; also guard `safeNext()` so a `?next=` pointing at a
   Volunteer-forbidden page falls back to the role home.
3. **`apps/web/src/app/(main)/app-header.tsx`** — `getNavItems()`: Volunteer sees
   only Results, Analytics, ER Scanner (drop Validate/Compare/ER Dashboard links).
4. **`apps/api/src/modules/er-dashboard/er-dashboard.controller.ts`** —
   `@Roles(VOLUNTEER, QA)` → `@Roles(QA)`.
5. **Tests**
   - `er-dashboard.controller.spec.ts` — roles metadata expectation → `['QA']`.
   - New middleware spec: apps/web has no test framework configured (AGENTS.md
     excludes `apps/web/**` from coverage); middleware verified via typecheck +
     build + manual dev-server walkthrough.

## Docs

- `docs/web.md`, `docs/api.md`, `docs/DEV-SETUP.md`, `docs/LOCAL-ROUTES.md`:
  update Volunteer access lists to ER Scanner only.

## Error handling

- Unknown role in cookie: treated as non-admin; falls through to role home
  `/validate` only if role unrecognized — mitigated by treating unmapped roles
  as having no allowed routes → redirect to `/login`.
- Stale sessions with old role claims: role comes from the session cookie at
  request time; users re-login on next session anyway.

## Testing

- API: run existing jest suites for er-dashboard + scan modules.
- Web: `pnpm typecheck`/lint/build; manual: Volunteer login → lands `/qr-scanner`,
  nav shows only ER Scanner; direct `/validate` bounce; QA and ADMIN flows
  unchanged.

## Out of scope

- QA role changes; DB schema changes; scan API role changes.
