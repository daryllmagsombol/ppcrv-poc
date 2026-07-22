# Authentication & User Management — Design Spec

**Date**: 2026-07-22
**Status**: Approved
**Author**: Team Leader (via brainstorming workflow)

## Overview

Add login, role-based access control, and an admin-only user management page to the PPCRV platform. Two roles only: **Admin** and **Volunteer**.

- **Volunteers** log in and can access `/validate` (precinct validation browse) and `/compare` (QR scan-to-compare upload).
- **Admins** log in and can additionally access `/user-management`, where they can add Volunteers, view all registered users, reset a volunteer's forgotten password, and activate/deactivate accounts.
- A default Admin user is auto-seeded on first-run so the system is testable immediately.

This is greenfield auth — no existing auth code, deps, guards, user table, middleware, or session handling exists in either `apps/api` or `apps/web` today.

## Goals

1. Secure login for Admins and Volunteers.
2. Role-based route protection on both API and web sides.
3. Admin-managed Volunteer accounts: create, list, reset password, activate/deactivate.
4. Default Admin user on first start.
5. Match existing code conventions (raw `pg`, no ORM, `onModuleInit` table creation, class-validator DTOs, plain Tailwind, App Router).

## Non-Goals (out of scope, future work)

- Email-backed self-service password reset (no SMTP configured).
- Promoting Volunteers to Admins (only the seeded Admin creates Volunteers; a future admin-management enhancement).
- Forcing first-login password change (deferred; flagged as future hardening).
- Migrating `scan_records.scanned_by` from free-text `VARCHAR(100)` to a foreign key on `users.id` (separate follow-up; the column currently receives the hardcoded string `"Volunteer"` at `apps/web/src/app/compare/page.tsx:152`).
- Dedicated admin UI for editing user details beyond password + active toggle.

## Tech Stack

- **Backend**: NestJS 11 (note: not 10), raw `pg` (node-postgres) driver, `@nestjs/config` global module, `class-validator` + `class-transformer` DTOs, Jest tests.
- **Password hashing**: `argon2` npm package (OWASP-recommended; bcrypt is the fallback).
- **Tokens**: `jsonwebtoken` (installed transitively by `@nestjs/jwt` — we'll add `@nestjs/jwt` + `@nestjs/passport` + `passport` + `passport-jwt`).
- **Frontend**: Next.js 15 App Router, plain Tailwind (existing PPCRV theme), no component lib, no form lib, bare `fetch('/api/...')` pattern.
- **Shared types**: `packages/shared` (currently empty) — natural home for `UserRole` enum, `User` type, and DTOs shared between api and web.

## Architecture

```mermaid
flowchart LR
    Browser[Browser / Next.js]
    MW[Next.js middleware.ts<br/>route guard via session cookie]
    Next[Next App Router pages<br/>/login /user-management etc.]
    API[NestJS API<br/>/api/auth /api/users]
    DB[(PostgreSQL<br/>users table)]

    Browser -->|httpOnly JWT cookie + session cookie| MW
    MW -->|redirect or allow| Next
    Next -->|fetch /api/* proxied via next.config rewrites| API
    API -->|JWT verify + argon2 verify + token_version check| DB
```

Two cookies are issued on login:

1. **`pprcv_token`** — `httpOnly`, `SameSite=Lax`, `Secure` in prod. Contains the signed JWT. Never readable by JS. Sent automatically by the browser on every `/api/*` call (same-origin via Next's `next.config.ts:4-11` rewrite). **This is the only authority the API trusts.**
2. **`pprcv_session`** — non-httpOnly, short-lived, contains `{ role, loggedIn: true }`. Read by `middleware.ts` for early client-side redirects only. **Never trusted by the API** — it's a UX cookie, not a security primitive.

## Data Model

### `users` table — created by `UsersService.onModuleInit`

```sql
CREATE TABLE IF NOT EXISTS users (
  id              SERIAL PRIMARY KEY,
  username        VARCHAR(50)  NOT NULL UNIQUE,
  email           VARCHAR(255) NOT NULL UNIQUE,
  first_name      VARCHAR(100) NOT NULL,
  last_name       VARCHAR(100) NOT NULL,
  middle_initial  VARCHAR(5),                         -- nullable; single letter, optional "."
  password_hash   TEXT         NOT NULL,              -- argon2id hash; never plaintext; never decrypted
  role            VARCHAR(10)  NOT NULL CHECK (role IN ('ADMIN','VOLUNTEER')),
  is_active       BOOLEAN      NOT NULL DEFAULT TRUE, -- soft-disable (deactivated users can't log in)
  token_version   INTEGER      NOT NULL DEFAULT 0,    -- stateless session revocation
  failed_login_count INTEGER   NOT NULL DEFAULT 0,    -- resets to 0 on successful login
  locked_until    TIMESTAMPTZ,                        -- null when not locked; populated during lockout
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  last_login_at   TIMESTAMPTZ
);
```

### Password handling — important correction

> The original brief requested "password (encrypted, decrypted at login)". **We do not decrypt.** Passwords are one-way hashed with **argon2id** (`@node-rs/argon2` or the `argon2` npm package). At login, the submitted plaintext is re-hashed with the stored salt and the two hashes are compared in constant time. Plaintext is never stored and never recoverable. This is the only secure approach; "decryption" is a misconception.

### `token_version` — stateless session revocation

Because we use stateless JWTs (no session table), we need a way to revoke existing sessions when an admin resets a volunteer's password or deactivates an account. `token_version` provides this: the JWT carries the user's `token_version` at issue time; `JwtAuthGuard` checks it against the DB row on every protected request. Bumping `token_version` invalidates all previously-issued JWTs for that user instantly. Adds one DB lookup per protected request — acceptable at this app's scale and far cheaper than a sessions table.

### `user_audit_log` table — audit trail for admin write actions

```sql
CREATE TABLE IF NOT EXISTS user_audit_log (
  id               SERIAL PRIMARY KEY,
  actor_user_id    INTEGER      NOT NULL REFERENCES users(id),
  action           VARCHAR(30)  NOT NULL CHECK (action IN
                     ('CREATE_USER','RESET_PASSWORD','ACTIVATE','DEACTIVATE')),
  target_user_id   INTEGER      REFERENCES users(id),  -- nullable for forward-compat; always populated for the four actions above
  detail           TEXT,                                 -- e.g. "by admin: edsel"
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
```

Created by `UsersService.onModuleInit` alongside the `users` table. Every admin write appends a row.

### Default Admin auto-seed

When `UsersService.onModuleInit` detects the `users` table did **not** exist before this run (i.e. it just created it), it inserts a single row:

```sql
INSERT INTO users (username, email, first_name, last_name, password_hash, role, is_active)
VALUES ($DEFAULT_ADMIN_USERNAME, 'admin@ppcrv.local', 'Default', 'Admin',
        $argon2id_hash_of_DEFAULT_ADMIN_PASSWORD, 'ADMIN', TRUE);
```

- Credentials come from `DEFAULT_ADMIN_USERNAME` and `DEFAULT_ADMIN_PASSWORD` env vars.
- The seed runs **once**. On subsequent restarts (table already exists), no seed.
- `email` is a fixed placeholder `admin@ppcrv.local` — admins can change it via future user-detail editing (out of scope here).

## Configuration & Secrets

New env vars (documented in `apps/api/.env.example` and `docs/DEV-SETUP.md`):

| Var | Required | Default | Purpose |
|---|---|---|---|
| `JWT_SECRET` | yes (prod) | auto-generated in dev with console warning | HMAC secret for signing JWTs |
| `JWT_EXPIRES_IN` | no | `7d` | Token lifetime |
| `DEFAULT_ADMIN_USERNAME` | no | `admin` | Seeded admin username |
| `DEFAULT_ADMIN_PASSWORD` | no | `ChangeMeNow!2026` | Seeded admin password (logged loudly on first boot) |

`JWT_SECRET` fails fast on boot if missing in a `NODE_ENV=production` check. In dev (`NODE_ENV !== 'production'`), the module auto-generates a stable random secret into `apps/api/.env` if absent, with a loud console warning.

In production, `JWT_SECRET` and the seeded admin password come from AWS SSM Parameter Store / Secrets Manager, consistent with the Redis `AUTH` token handling documented at `README.md:778`.

## API Design

### New NestJS Modules

Registered in `apps/api/src/app.module.ts:9` (currently imports `ConfigModule, ResultsModule, ScanModule, AnalyticsModule, RedisModule, PrecinctModule`):

- `AuthModule` — login, logout, current-user
- `UsersModule` — admin user management

A `JwtAuthGuard` is registered **globally** in `app.module.ts`, and a `@Public()` decorator opts out of it for `/api/auth/login`.

### `AuthModule` — `apps/api/src/modules/auth/`

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/auth/login` | `@Public()` | — | `{ username, password }` → on success sets `pprcv_token` (httpOnly) + `pprcv_session` (non-httpOnly) cookies; bumps `last_login_at`; returns safe user object |
| `POST` | `/api/auth/logout` | authenticated | any | Clears both cookies |
| `GET` | `/api/auth/me` | authenticated | any | Returns current user (`id, username, email, first_name, last_name, middle_initial, role`) — used by web to know who's logged in |

#### Login flow

1. Receive `{ username, password }`.
2. Look up user by `username`.
3. If not found or `is_active = false` → `401 Unauthorized` (same error message to avoid username enumeration).
4. **Login rate limit**: in-memory per-username counter; after 5 failed attempts in 15 minutes the account is locked for 30 minutes (`locked_until` is computed in-process and persisted alongside the user row — we'll add `locked_until TIMESTAMPTZ` and `failed_login_count INTEGER` columns to the `users` table for this). Reset on successful login.
5. Verify password with `argon2.verify(stored_hash, submitted)`, constant-time.
6. Increment `token_version`? No — login does not rotate `token_version` (that would invalidate same-user concurrent logins on other devices). Login only updates `last_login_at` and resets the failed-attempt counters.
7. Sign JWT `{ sub: user.id, role: user.role, tv: user.token_version }` with `JWT_SECRET`, expiry `JWT_EXPIRES_IN`.
8. Set cookies:
   - `pprcv_token`: `httpOnly=true; SameSite=Lax; Secure=(NODE_ENV==='production'); Path=/; Max-Age=604800`
   - `ppcrv_session`: `httpOnly=false; SameSite=Lax; Secure=(prod); Path=/; Max-Age=604800; value=base64({role,loggedIn:true})`
9. Return user object (no `password_hash`).

### `UsersModule` — `apps/api/src/modules/users/`

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/users?page=&limit=` | authenticated | ADMIN | List all users (paginated, excludes `password_hash`) |
| `POST` | `/api/users` | authenticated | ADMIN | Create a Volunteer or Admin (`{ username, email, first_name, last_name, middle_initial?, password, role? }`; `role` defaults to `VOLUNTEER`) |
| `PATCH` | `/api/users/:id/reset-password` | authenticated | ADMIN | `{ new_password }` → re-hash, store, bump `token_version`, append audit log → revokes all of that user's existing sessions |
| `PATCH` | `/api/users/:id/status` | authenticated | ADMIN | `{ is_active: boolean }` → toggle; on deactivation also bump `token_version`; append audit log |

### Guards

- **`JwtAuthGuard`** (global): extracts `pprcv_token` cookie, `jwt.verify()` against `JWT_SECRET`; on valid, loads user from DB by `sub`; rejects if (a) user not found, (b) `is_active = false`, or (c) `token_version` in JWT != DB row. Attaches `req.user`.
- **`RolesGuard`** (per-handler): reads `@Roles('ADMIN')` metadata; rejects with `403` if `req.user.role` doesn't match. Used only on `/api/users/*`.

### DTO conventions

class-validator + class-transformer, matching `apps/api/src/modules/precinct/dto/precinct-query.dto.ts`:

- `LoginDto`: `username` (`@IsString`, `@Length(3,50)`, `@Matches(/^[a-zA-Z0-9_.-]+$/)`) + `password` (`@IsString`, `@Length(8,128)`).
- `CreateUserDto`: `username`, `email` (`@IsEmail`), `first_name` (`@Length(1,100)`), `last_name` (`@Length(1,100)`), `middle_initial` (`@IsOptional`, `@Length(0,5)`), `password` (`@Length(12,128)` — OWASP/NIST-aligned), `role` (`@IsOptional`, `@IsIn(['ADMIN','VOLUNTEER'])`).
- `ResetPasswordDto`: `new_password` (`@Length(12,128)`).
- `ToggleStatusDto`: `is_active` (`@IsBoolean`).

## Frontend — `apps/web`

### New files

**`apps/web/src/middleware.ts`** — Next.js App Router middleware. Runs on every protected route:

| Condition | Effect |
|---|---|
| hitting `/login` while already authenticated | redirect to role-default (`/user-management` for ADMIN, `/validate` for VOLUNTEER) |
| hitting `/validate`, `/compare`, `/user-management` while unauthenticated | redirect to `/login` |
| hitting `/user-management` while authenticated but role != ADMIN | redirect to `/validate` |

Reads the non-httpOnly `pprcv_session` cookie (just `role` + `loggedIn` flag) — purely for early redirects, no security trust.

**`apps/web/src/app/login/page.tsx`** — `'use client'`. Plain Tailwind form (matches existing pages; no form lib introduced). On success: `router.replace('/user-management')` for admins, `/validate` for volunteers. Reuses `lib/api.ts` (below).

**`apps/web/src/app/user-management/page.tsx`** — `'use client'`, admin-only:
- Table of all users from `/api/users` (columns: username, full name, email, role badge, status badge, last login).
- "Add Volunteer" inline form / modal with all fields from `CreateUserDto`.
- Per-row actions: "Reset password" (prompt for new password, calls `/api/users/:id/reset-password`), "Activate / Deactivate" toggle.
- Reuses the existing Tailwind palette `ink`/`ballot`/`stamp` for badges.

**`apps/web/src/lib/api.ts`** — tiny shared `fetchJson` wrapper. Refactors the duplicated `getApiUrl()`/`fetchJson()` from `apps/web/src/app/validate/page.tsx:5-14`, `results/page.tsx:8-11`, `compare/page.tsx:8-11` so the new pages aren't another copy-paste. Existing pages are not refactored in this slice (out of scope) but the helper is available for them later.

### Updated files

**`apps/web/src/app/layout.tsx`** (currently `:19-31` only links `/results` + `/analytics`):
- Show `/validate` + `/compare` links when authenticated as VOLUNTEER+.
- Show `/user-management` link when ADMIN.
- Show username + "Logout" button when authenticated.
- Hide these links when unauthenticated.
- Gating state comes from `/api/auth/me` (called in the root layout) + the `pprcv_session` cookie for instant first paint.

**`apps/api/src/app.module.ts`** — add `AuthModule`, `UsersModule`, register `JwtAuthGuard` globally with `@Public()` opt-out. No changes to existing modules' behavior.

**`apps/api/.env.example`** — add `JWT_SECRET`, `JWT_EXPIRES_IN`, `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_PASSWORD`.

**`docs/DEV-SETUP.md`** — add an "Authentication" section documenting new env vars and the default admin credentials.

## Security Considerations

- **No password plaintext** anywhere — hashed with argon2id; never logged.
- **No token enumeration** — login returns the same error for "user not found" and "wrong password".
- **Constant-time password comparison** — provided by argon2's `verify`.
- **httpOnly JWT cookie** — immune to XSS token theft.
- **CSRF** — `SameSite=Lax` cookie blocks cross-site POST CSRF on the cookie-bearing endpoints. All our mutating endpoints are JSON-bodied POST/PATCH (not form-encodable), which combined with SameSite=Lax is adequate for this internal-scale app. (Future hardening: add a double-submit CSRF token or SameSite=Strict if the app grows.)
- **Login rate limiting** — 5 failures / 15 minutes → 30-minute account lockout. Counters stored in the `users` row (`failed_login_count`, `locked_until` — both added to the table).
- **Session revocation** — `token_version` bump on password reset and on deactivation.
- **Audit log** — `user_audit_log` records `CREATE_USER`, `RESET_PASSWORD`, `ACTIVATE`, `DEACTIVATE` with `actor_user_id` + `target_user_id` + timestamp.
- **JWT lifetime** — 7 days; revocable via `token_version`.
- **No role escalation** — `CreateUserDto.role` defaults to `VOLUNTEER`; an admin can set it to `ADMIN` (we don't hide this — admins creating admins is allowed in this slice; a future ACL refinement is out of scope).

## Testing

Jest + `Test.createTestingModule` matching `apps/api/src/modules/analytics/__tests__/analytics.controller.spec.ts`:

- `auth.controller.spec.ts` — login success, login wrong password (401), login unknown user (401), login deactivated (401), login rate limit triggered, logout clears cookie, `/me` returns current user.
- `auth.service.spec.ts` — `verifyPassword`, `signToken`, `issueCookies`.
- `users.controller.spec.ts` — list (non-admin → 403), create user (validation errors), reset-password (bumps `token_version`), toggle status.
- `users.service.spec.ts` — `hashPassword`, `onModuleInit` table creation + default admin seed (only on first-run), audit log append on each write.
- Guards: `JwtAuthGuard` rejects expired/invalid/inactive/token_version-mismatch; `RolesGuard` rejects non-admin.

All DB-touching tests are mocked at the `pg.Pool` boundary (no live DB in unit tests).

## File Layout Summary

```
packages/shared/src/index.ts              # UserRole enum, User type, DTO shapes shared by api + web

apps/api/src/
  app.module.ts                            # +AuthModule, +UsersModule, +global JwtAuthGuard
  modules/auth/
    auth.module.ts
    auth.controller.ts                     # /api/auth/login, /logout, /me
    auth.service.ts                        # login, logout, getCurrentUser
    jwt.strategy.ts                        # cookie extraction + jwt.verify
    jwt-auth.guard.ts                      # global guard; checks is_active + token_version
    roles.decorator.ts                     # @Roles('ADMIN')
    roles.guard.ts                         # reads @Roles metadata
    public.decorator.ts                    # @Public() to opt out of global guard
    dto/login.dto.ts
    __tests__/{auth.controller,auth.service,jwt-auth.guard}.spec.ts
  modules/users/
    users.module.ts
    users.controller.ts                    # /api/users, /api/users/:id/reset-password, /:id/status
    users.service.ts                       # CRUD + onModuleInit CREATE TABLE + default admin seed + audit log
    dto/{create-user,reset-password,toggle-status}.dto.ts
    __tests__/{users.controller,users.service}.spec.ts

apps/web/src/
  middleware.ts                            # route protection + role gating (reads pprcv_session)
  lib/api.ts                               # shared fetchJson (credentials: include)
  app/login/page.tsx                       # login form
  app/user-management/page.tsx             # admin user management
  app/layout.tsx                           # +auth-aware nav + logout + username display
  app/validate/page.tsx                    # unchanged (now behind the guard via middleware)
  app/compare/page.tsx                     # unchanged (now behind the guard via middleware)

apps/api/.env.example                      # +JWT_SECRET, +JWT_EXPIRES_IN, +DEFAULT_ADMIN_*
docs/DEV-SETUP.md                          # +Authentication section
docs/superpowers/specs/2026-07-22-auth-user-management-design.md  # this document
docs/superpowers/plans/2026-07-22-auth-user-management-plan.md    # implementation plan (next step)
```

## Recommended Additions (accepted during brainstorming)

These extend the original brief; all were accepted by the team leader:

1. **argon2id hashing** instead of "encryption/decryption" — non-negotiable for correctness.
2. **`token_version` stateless revocation** — bumps on password reset and deactivation.
3. **`is_active` + deactivation** soft-delete — preserves `scan_records.scanned_by` referential integrity.
4. **Default admin auto-seed** — only on first `CREATE TABLE`.
5. **Login rate limiting** — 5 failures / 15 min → 30-min lockout; counters stored in `users` row.
6. **`user_audit_log` table** — records admin write actions with actor + target + timestamp.
7. **`scan_records.scanned_by` real-user attribution** — explicit follow-up, NOT in this slice (flagged to prevent forgetting).
8. **Force-change-password on first login** — explicit follow-up, NOT in this slice (flagged as future hardening).

## Open Questions for Implementation

- Exact argon2 parameter set (memory cost, time cost, parallelism) — will use OWASP defaults: `m=19456 KiB, t=2, p=1`.
- Whether to also rotate `token_version` on a successful login (decision: no, to allow multi-device login) — already resolved above.
- Final default admin password literal in docs vs. force-env-on-first-run — chosen force-env-on-first-run with a documented default `ChangeMeNow!2026` and a loud console warning on first boot.

## Acceptance Criteria

1. `pnpm dev` starts API + web with no manual DB setup; the `users` table and default admin are seeded automatically on first run.
2. The default admin can log in at `/login` using `DEFAULT_ADMIN_USERNAME` + `DEFAULT_ADMIN_PASSWORD`.
3. After login, an Admin lands on `/user-management`; a Volunteer lands on `/validate`.
4. Direct navigation to `/validate` or `/compare` while unauthenticated redirects to `/login`.
5. Direct navigation to `/user-management` while authenticated as a Volunteer redirects to `/validate`.
6. At `/user-management`, an Admin can: see all users, add a new Volunteer, reset a Volunteer's password (the Volunteer's existing session is revoked), and deactivate/activate a user (deactivated users cannot log in).
7. `/api/users/*` returns `403` for Volunteers and `401` for unauthenticated callers.
8. `/api/auth/me` returns the current user without `password_hash`.
9. Password resets and status toggles are recorded in `user_audit_log`.
10. Five failed login attempts for the same username in 15 minutes lock the account for 30 minutes.
11. All new API modules pass `apps/api` Jest tests with no live DB required (mocked `pg.Pool`).