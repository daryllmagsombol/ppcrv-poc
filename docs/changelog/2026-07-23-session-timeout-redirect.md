# Changelog: Session Timeout & Expired Session Redirect

**Branch:** `feature/session-timeout`
**Date:** 2026-07-23

## Summary

Reduced session timeout from 7 days to 24 hours. Sessions now invalidate on application restart (ephemeral JWT secret in dev). Added client-side 401 handling that clears the stale session cookie and redirects to `/login` instead of creating an infinite redirect loop. Suppressed the spurious 401 console error on public pages by skipping the `/auth/me` call when no session cookie exists.

---

## Changes

### API (`apps/api/`)

| File | Change |
|------|--------|
| `src/modules/auth/auth.module.ts` | Default `expiresIn` changed from `'7d'` to `'24h'`. Removed dev `.env` persistence of `JWT_SECRET` — now generates a fresh ephemeral secret on every restart, invalidating all prior JWTs. Removed unused `fs` and `path` imports. |
| `src/modules/auth/auth.service.ts` | Cookie `maxAge` changed from `7 days` to `24 hours`. |
| `.env` | Removed persisted `JWT_SECRET` (was auto-generated on first run). Added `JWT_EXPIRES_IN=24h`. |
| `.env.example` | Default `JWT_EXPIRES_IN` changed from `7d` to `24h`. Updated comments to reflect ephemeral secret behavior. |

### Web (`apps/web/`)

| File | Change |
|------|--------|
| `src/lib/api.ts` | Added `shouldRedirectToLogin()` — guards against redirect loops (`/auth/me`, `/auth/login`, and already-on-`/login` are excluded). Added `clearSessionCookie()` and `hasSessionCookie()` helpers. Added 401 interceptor in `apiJson()`: on any non-auth 401 response, clears the `pprcv_session` cookie then hard-redirects to `/login?next=<current_path>`. |
| `src/app/nav-auth.tsx` | Calls `hasSessionCookie()` before `/auth/me` — skips the request entirely when no session cookie exists, eliminating the 401 console error on public pages. Calls `clearSessionCookie()` when `getCurrentUser()` returns null, ensuring middleware sees the correct auth state on subsequent navigation. |

---

## Behavior

| Scenario | Before | After |
|----------|--------|-------|
| Session duration | 7 days | 24 hours |
| App restart in dev | Sessions survive (JWT secret persisted in `.env`) | All sessions invalidated (fresh ephemeral secret) |
| API returns 401 on protected page | User stuck; no redirect | Cookie cleared, redirected to `/login?next=...` |
| Expired session on `/user-management` after restart | Infinite redirect loop (middleware: authenticated, API: not) | Cookie cleared, login page renders correctly |
| Unauthenticated user on public page (`/`, `/results`) | 401 `GET /api/auth/me` logged in console | No request made, no console error |
| Production | Unchanged — `JWT_SECRET` still required via env var | Unchanged |
