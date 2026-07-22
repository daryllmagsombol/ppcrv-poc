# Changelog: Authentication & User Management

**Branch:** `feature/poc-login`
**Date:** 2026-07-22

## Summary

Added login, role-based access control (Admin and Volunteer), and an admin-only User Management page. Admins can add Volunteers, view all registered users, reset forgotten passwords, and activate/deactivate accounts. A default admin user is auto-seeded on first run. This is the first authentication system in the repo — previously all routes were public.

---

## Database Changes

### `users` — New Table

Created by `UsersService.onModuleInit` (same `CREATE TABLE IF NOT EXISTS` pattern as `scan_records` in `apps/api/src/modules/scan/scan.service.ts:25`). No migration framework introduced.

| Column | Type | Default | Description |
|---|---|---|---|
| `id` | `SERIAL` | — | Primary key |
| `username` | `VARCHAR(50)` | — | Unique login identifier |
| `email` | `VARCHAR(255)` | — | Unique email |
| `first_name` | `VARCHAR(100)` | — | First name |
| `last_name` | `VARCHAR(100)` | — | Last name |
| `middle_initial` | `VARCHAR(5)` | — | Nullable; single letter, optional "." |
| `password_hash` | `TEXT` | — | argon2id hash (never plaintext, never decrypted) |
| `role` | `VARCHAR(10)` | — | `ADMIN` or `VOLUNTEER` (CHECK constraint) |
| `is_active` | `BOOLEAN` | `TRUE` | Soft-disable (deactivated users can't log in) |
| `token_version` | `INTEGER` | `0` | Stateless session revocation counter |
| `failed_login_count` | `INTEGER` | `0` | Resets to 0 on successful login |
| `locked_until` | `TIMESTAMPTZ` | — | Null when not locked; populated during lockout |
| `created_at` | `TIMESTAMPTZ` | `NOW()` | Record created |
| `updated_at` | `TIMESTAMPTZ` | `NOW()` | Record last modified |
| `last_login_at` | `TIMESTAMPTZ` | — | Last successful login timestamp |

### `user_audit_log` — New Table

| Column | Type | Description |
|---|---|---|
| `id` | `SERIAL` | Primary key |
| `actor_user_id` | `INTEGER` | FK → `users(id`; admin who performed the action |
| `action` | `VARCHAR(30)` | `CREATE_USER`, `RESET_PASSWORD`, `ACTIVATE`, `DEACTIVATE` |
| `target_user_id` | `INTEGER` | FK → `users(id)`- the user acted upon |
| `detail` | `TEXT` | Optional context (e.g. `username=vol1` |
| `created_at` | `TIMESTAMPTZ` | When the action occurred |

### Default Admin Auto-Seed

On first run (when the `users` table does not yet exist), `UsersService.onModuleInit` seeds a single admin row:

- **Username:** `DEFAULT_ADMIN_USERNAME` env var (default: `admin`)
- **Password:** `DEFAULT_ADMIN_PASSWORD` env var (default: `ChangeMeNow!2026`)
- **Email:** `admin@ppcrv.local`
- **Role:** `ADMIN`
- **is_active:** `TRUE`

The seed runs **only once** — on subsequent restarts (table already exists), no seeding occurs. A loud console warning is logged on first boot.

---

## Backend — New Auth Module

### Files Added

| File | Purpose |
|---|---|
| `apps/api/src/modules/auth/auth.module.ts` | NestJS module; registers JwtModule, global JwtAuthGuard, RolesGuard |
| `apps/api/src/modules/auth/auth.controller.ts` | `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` |
| `apps/api/src/modules/auth/auth.service.ts` | Login, token verification, cookie management, rate limiting |
| `apps/api/src/modules/auth/auth.types.ts` | Shared types: `AuthUser`, `SafeUser`, `JwtPayload`, `UserRole`, cookie names, rate-limit constants |
| `apps/api/src/modules/auth/password-hasher.ts` | argon2id hashing/verification (OWASP defaults: m=19456, t=2, p=1) |
| `apps/api/src/modules/auth/jwt-auth.guard.ts` | `JwtAuthGuard` (global) + `RolesGuard` |
| `apps/api/src/modules/auth/roles.decorator.ts` | `@Roles('ADMIN')` metadata decorator |
| `apps/api/src/modules/auth/public.decorator.ts` | `@Public()` decorator to opt out of global guard |
| `apps/api/src/modules/auth/dto/login.dto.ts` | Login request validation |
| `apps/api/src/modules/auth/__tests__/jwt-auth.guard.spec.ts` | Guard unit tests (8 tests) |
| `apps/api/src/modules/auth/__tests__/auth.service.spec.ts` | Auth service integration tests (7 tests) |
| `apps/api/src/modules/auth/__tests__/auth.controller.spec.ts` | Auth controller mock tests (4 tests) |

### API Endpoints

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `POST` | `/api/auth/login` | `@Public()` | — | `{ username, password }` → sets httpOnly JWT cookie + non-httpOnly session cookie |
| `POST` | `/api/auth/logout` | authenticated | any | Clears both cookies |
| `GET` | `/api/auth/me` | authenticated | any | Returns current user (no password_hash) |

### Auth Model

- **Password hashing:** argon2id (`@node-rs/argon2`) — never stored or decrypted in plaintext
- **Tokens:** JWT signed with `JWT_SECRET`, 7-day expiry, stored in `ppcrv_token` httpOnly cookie
- **Session indicator:** `pprcv_session` non-httpOnly cookie (base64-encoded `{role, loggedIn}`) — read by Next.js middleware for early client-side redirects only; **not trusted by the API**
- **Stateless revocation:** `token_version` bumped on password reset and deactivation — invalidates all previously-issued JWTs for that user
- **Login rate limiting:** 5 failed attempts within 15 minutes → 30-minute account lockout (counters in `users` row: `failed_login_count`, `locked_until`)
- **Guards:** `JwtAuthGuard` registered globally (all routes require auth unless marked `@Public()`); `RolesGuard` enforces `@Roles()` metadata

---

## Backend — New Users Module

### Files Added

| File | Purpose |
|---|---|
| `apps/api/src/modules/users/users.module.ts` | NestJS module registration |
| `apps/api/src/modules/users/users.controller.ts` | Admin-only user management endpoints |
| `apps/api/src/modules/users/users.service.ts` | CRUD + `onModuleInit` table creation + default admin seed + audit log |
| `apps/api/src/modules/users/dto/create-user.dto.ts` | Create user validation |
| `apps/api/src/modules/users/dto/reset-password.dto.ts` | Reset password validation |
| `apps/api/src/modules/users/dto/toggle-status.dto.ts` | Activate/deactivate validation |
| `apps/api/src/modules/users/dto/list-users.dto.ts` | List/pagination validation |
| `apps/api/src/modules/users/__tests__/users.service.spec.ts` | Users service integration tests (7 tests) |
| `apps/api/src/modules/users/__tests__/users.controller.spec.ts` | Users controller mock tests (5 tests) |

### API Endpoints

| Method | Path | Auth | Role | Purpose |
|---|---|---|---|---|
| `GET` | `/api/users?page=&limit=` | authenticated | ADMIN | List all users (paginated, excludes `password_hash`) |
| `POST` | `/api/users` | authenticated | ADMIN | Create a Volunteer or Admin |
| `PATCH` | `/api/users/:id/reset-password` | authenticated | ADMIN | Set new password → bumps `token_version` (revokes existing sessions) |
| `PATCH` | `/api/users/:id/status` | authenticated | ADMIN | Toggle `is_active` → bumps `token_version` on deactivation |

All admin write actions (create, reset password, activate, deactivate) append a row to `user_audit_log`.

---

## Backend — Files Modified

| File | Change |
|---|---|
| `apps/api/src/app.module.ts` | Added `AuthModule` + `UsersModule` to imports |
| `apps/api/src/main.ts` | Added `cookie-parser` middleware + credentialed CORS |
| `apps/api/src/modules/results/results.controller.ts` | Added `@Public()` (public dashboard) |
| `apps/api/src/modules/analytics/analytics.controller.ts` | Added `@Public()` (public dashboard) |
| `apps/api/src/modules/precinct/precinct.controller.ts` | Added `@Public()` (public) |
| `apps/api/package.json` | Added deps: `@nestjs/jwt`, `@node-rs/argon2`, `cookie-parser`, `@types/cookie-parser` |
| `apps/api/.env.example` | Added `JWT_SECRET`, `JWT_EXPIRES_IN`, `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_PASSWORD` |
| `apps/api/.env` | Added `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_PASSWORD` (now gitignored) |
| `.gitignore` | Added `apps/api/.env` to prevent secret leakage |

---

## Frontend — New Pages & Components

### Files Added

| File | Purpose |
|---|---|
| `apps/web/src/app/login/page.tsx` | Login page with show/hide password field |
| `apps/web/src/app/user-management/page.tsx` | Admin user management (add, list, reset password, activate/deactivate) |
| `apps/web/src/app/nav-auth.tsx` | Auth-aware navigation (role-gated links, username display, logout) |
| `apps/web/src/components/password-field.tsx` | Reusable password input with Show/Hide toggle |
| `apps/web/src/middleware.ts` | Next.js middleware for route protection + role gating |
| `apps/web/src/lib/api.ts` | Shared typed fetch client (login, logout, me, users CRUD) |

### Files Modified

| File | Change |
|---|---|
| `apps/web/src/app/layout.tsx` | Replaced hardcoded nav with `<NavAuth />` component |

### Route Protection Rules (middleware.ts)

| Condition | Effect |
|---|---|
| Unauthenticated hitting `/validate`, `/compare`, `/user-management` | Redirect to `/login?next=...` |
| Authenticated hitting `/login` | Redirect to role home (`/user-management` for Admin, `/validate` for Volunteer) |
| Authenticated non-Admin hitting `/user-management` | Redirect to `/validate` |
| Authenticated Admin hitting `/validate` or `/compare` | Redirect to `/user-management` (admins manage users, not validation) |

All middleware redirect responses include `Cache-Control: no-store, max-age=0` to prevent the Next.js Router Cache from replaying stale auth-state-dependent redirects.

### Navigation (NavAuth)

- **Public:** Results, Analytics always visible
- **Volunteer only:** Validate, Compare links shown
- **Admin only:** User Management link shown
- **Authenticated:** Username + role display + Logout button
- **Unauthenticated:** Login link

### Post-Login Redirect

Uses `window.location.assign()` (hard navigation) instead of `router.replace()` (soft navigation) to bypass the Next.js App Router client cache, which was replaying stale middleware redirects observed before login.

---

## Security Considerations

- **No password plaintext** — hashed with argon2id; never logged
- **No username enumeration** — same error message for "user not found" and "wrong password"
- **Constant-time password comparison** — provided by argon2's `verify`
- **httpOnly JWT cookie** — immune to XSS token theft
- **SameSite=Lax** — blocks cross-site CSRF on cookie-bearing endpoints
- **Login rate limiting** — 5 failures / 15 min → 30-min lockout
- **Stateless session revocation** — `token_version` bump on password reset and deactivation
- **Audit log** — all admin write actions recorded with actor + target + timestamp
- **`apps/api/.env` gitignored** — prevents `JWT_SECRET` and admin password leakage

---

## New Environment Variables

| Var | Required | Default | Description |
|---|---|---|---|
| `JWT_SECRET` | yes (prod) | auto-generated in dev | HMAC secret for signing JWTs |
| `JWT_EXPIRES_IN` | no | `7d` | JWT lifetime |
| `DEFAULT_ADMIN_USERNAME` | no | `admin` | Seeded admin username |
| `DEFAULT_ADMIN_PASSWORD` | no | `ChangeMeNow!2026` | Seeded admin initial password (change immediately) |

In production, `JWT_SECRET` and `DEFAULT_ADMIN_PASSWORD` should come from AWS SSM Parameter Store / Secrets Manager. In dev, `AuthModule.ensureJwtSecret()` auto-generates and persists a random secret to `apps/api/.env` if missing (with a console warning).

---

## Documentation

| File | Change |
|---|---|
| `docs/DEV-SETUP.md` | Added Authentication section (env vars, first login, auth model summary); updated test count to 74 |
| `docs/superpowers/specs/2026-07-22-auth-user-management-design.md` | Design spec (approved before implementation) |
| `docs/changelog/2026-07-22-auth-user-management.md` | This changelog |

---

## Verification

- Backend TypeScript compilation: **PASS** (`npx tsc --noEmit`)
- Frontend TypeScript compilation: **PASS** (`npx tsc --noEmit`)
- Backend tests: **74 passed** (11 suites — auth guard/service/controller, users service/controller, plus existing analytics/results/scan/precinct tests still green)
- Frontend production build: **PASS** (`npx next build` — all 7 routes compiled, middleware 34.3 kB)
- End-to-end runtime verification against live PostgreSQL:
  - Seeded admin login with `admin` / `ChangeMeNow!2026` → sets cookies, returns safe user ✓
  - `/api/users` lists users (admin) ✓
  - Volunteer gets `403` on `/api/users`, `200` on `/api/scan/history` ✓
  - Anonymous gets `401` on protected routes, `200` on public routes ✓
  - Password reset invalidates old tokens (token_version bump) ✓
  - Deactivation blocks re-login ✓
  - `user_audit_log` records CREATE/RESET/ACTIVATE/DEACTIVATE with actor + target ✓
- Manual browser testing:
  - Login redirects admin to `/user-management`, volunteer to `/validate` ✓
  - Middleware enforces all route protection + role gating rules ✓
  - Show/hide password toggle works on login, add-user, and reset-password forms ✓

---

## First Login Instructions

1. Start API + Web (`pnpm dev`).
2. Visit `https://localhost:3000/login`.
3. Sign in with `admin` / `ChangeMeNow!2026` (or whatever `DEFAULT_ADMIN_*` you set in `apps/api/.env`).
4. As admin you land on `/user-management`. **Change the default admin password immediately.**
5. Add Volunteers — give them their username + initial password out-of-band (no email self-service reset is configured).

---

## Out of Scope (Future Work)

- Email-backed self-service password reset (no SMTP configured)
- Promoting Volunteers to Admins (only the seeded Admin creates Volunteers)
- Forcing first-login password change for admin-created volunteers
- Migrating `scan_records.scanned_by` from free-text `VARCHAR(100)` to a FK on `users.id` (currently hardcoded to `"Volunteer"` at `apps/web/src/app/compare/page.tsx:152`)
- Shared types in `packages/shared` (currently types are defined locally per app, matching the repo's existing analytics-types duplication convention)
- Adding a Prisma/TypeORM migration framework (currently uses `CREATE TABLE IF NOT EXISTS` on init, matching the `scan_records` precedent)