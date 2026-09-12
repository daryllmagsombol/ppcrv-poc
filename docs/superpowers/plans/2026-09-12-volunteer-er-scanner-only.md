# Volunteer ER-Scanner-Only Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restrict the `VOLUNTEER` role to the ER Scanner page (`/qr-scanner`) only — middleware, login redirect, nav, and the ER Dashboard API guard.

**Architecture:** Replace `apps/web/src/middleware.ts`'s chain of role-specific if-blocks with a declarative `ROLE_HOME` / `ROLE_ALLOWED` table and one generic "is this route allowed for this role" check. Trim the nav and login `roleHome()` to match, and drop `VOLUNTEER` from the ER Dashboard controller's `@Roles` so API-level enforcement matches the UI.

**Tech Stack:** Next.js middleware (Edge runtime), NestJS guards, Jest (API), TypeScript.

**Spec:** `docs/superpowers/specs/2026-09-12-volunteer-er-scanner-only-design.md`

## Global Constraints

- QA access unchanged: `/validate`, `/compare`, `/er-dashboard`; QA hitting `/qr-scanner` → `/validate`.
- ADMIN access unchanged: `/user-management`, `/etl-dashboard`; ADMIN hitting any staff tool → `/user-management`.
- Every redirect sets `Cache-Control: no-store, max-age=0` (existing NO_STORE pattern).
- Unmapped/unknown roles: fail-closed, zero allowed routes → `/login`.
- Public routes `/results`, `/analytics` (not in middleware matcher) stay open.
- API `scan.controller.ts` upload/parse stay `@Roles(VOLUNTEER)` — untouched.
- Code style per AGENTS.md: no comments unless needed, `readonly` constructor members, no emoji.
- Middleware has no test framework (AGENTS.md excludes `apps/web/**` from coverage); verified by typecheck/build + manual walkthrough.

---

### Task 1: Rewrite middleware as a role-route table

**Files:**
- Modify: `apps/web/src/middleware.ts` (full rewrite, 101 lines)

**Interfaces:**
- Consumes: session cookie `pprcv_session` (base64 JSON `{ loggedIn, role }`), unchanged.
- Produces: exported-for-test constants `ROLE_HOME`, `ROLE_ALLOWED` (record of role → path / path prefixes). No other module imports these today.

- [ ] **Step 1: Rewrite `apps/web/src/middleware.ts`**

```ts
import { NextResponse, type NextRequest } from 'next/server';

const LOGIN_PATH = '/login';
const PUBLIC_PREFIXES = ['/login', '/results', '/analytics'];

// Role → landing page after login or when bounced from a forbidden route.
const ROLE_HOME: Record<string, string> = {
  ADMIN: '/user-management',
  QA: '/validate',
  VOLUNTEER: '/qr-scanner',
};

// Role → routes (exact or prefix) the role may access. Unknown roles get [].
const ROLE_ALLOWED: Record<string, string[]> = {
  ADMIN: ['/user-management', '/etl-dashboard'],
  QA: ['/validate', '/compare', '/er-dashboard'],
  VOLUNTEER: ['/qr-scanner'],
};

const FALLBACK_HOME = '/qr-scanner'; // VOLUNTEER is the least-privileged role

interface SessionPayload {
  role?: string;
  loggedIn?: boolean;
}

function readSession(req: NextRequest): SessionPayload | null {
  const raw = req.cookies.get('pprcv_session')?.value;
  if (!raw) return null;
  try {
    // atob is a global in both Edge and Node runtimes; payload is ASCII JSON.
    const json = atob(raw);
    const parsed = JSON.parse(json) as SessionPayload;
    return parsed?.loggedIn === true ? parsed : null;
  } catch {
    return null;
  }
}

function matches(pathname: string, routes: string[]): boolean {
  return routes.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

function noStoreRedirect(url: URL): NextResponse {
  const res = NextResponse.redirect(url);
  res.headers.set('Cache-Control', 'no-store, max-age=0');
  return res;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const session = readSession(req);
  const role = session?.role ?? '';
  const authenticated = session !== null;

  // 1) Unauthenticated hitting an auth-gated route → /login?next=…
  const isAuthGated = Object.values(ROLE_ALLOWED).some((r) => matches(pathname, r));
  if (!authenticated && isAuthGated) {
    const url = new URL(LOGIN_PATH, req.url);
    url.searchParams.set('next', pathname);
    return noStoreRedirect(url);
  }

  // 2) Authenticated hitting /login → role home
  if (pathname === LOGIN_PATH && authenticated) {
    return noStoreRedirect(new URL(ROLE_HOME[role] ?? FALLBACK_HOME, req.url));
  }

  // 3) Public routes stay open to everyone (incl. authenticated roles)
  if (matches(pathname, PUBLIC_PREFIXES)) return NextResponse.next();

  // 4) Generic role gate: route must be in ROLE_ALLOWED[role]
  const allowed = ROLE_ALLOWED[role] ?? [];
  if (!matches(pathname, allowed)) {
    if (role && ROLE_HOME[role]) {
      return noStoreRedirect(new URL(ROLE_HOME[role], req.url));
    }
    return noStoreRedirect(new URL(LOGIN_PATH, req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/login', '/validate', '/compare', '/user-management', '/qr-scanner', '/etl-dashboard', '/er-dashboard'],
};
```

Note: `/results` and `/analytics` are not in the matcher so they never hit the
middleware — `PUBLIC_PREFIXES` is belt-and-braces for `/login` handling. The
unauthenticated + not-auth-gated case (e.g. anonymous `/login`) falls through
to `NextResponse.next()`.

- [ ] **Step 2: Verify redirect behavior matrix**

Run: `cd apps/web && npx tsc --noEmit`
Expected: no errors.

Mentally (or via dev server) verify:
| Scenario | Result |
|---|---|
| Volunteer → `/validate` | redirect `/qr-scanner` |
| Volunteer → `/compare` | redirect `/qr-scanner` |
| Volunteer → `/er-dashboard` | redirect `/qr-scanner` |
| Volunteer → `/user-management` | redirect `/qr-scanner` (was `/validate`) |
| Volunteer login | lands `/qr-scanner` |
| QA → `/qr-scanner` | redirect `/validate` |
| QA → `/user-management` | redirect `/validate` |
| ADMIN → `/validate` | redirect `/user-management` |
| Anonymous → any gated route | `/login?next=…` |
| Cookie role garbage | redirect `/login` (fail-closed) |

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/middleware.ts
git commit -m "feat(web): declarative role-route table in middleware; Volunteer restricted to /qr-scanner"
```

### Task 2: Login redirect + nav for Volunteer

**Files:**
- Modify: `apps/web/src/app/(main)/login/page.tsx:10-25`
- Modify: `apps/web/src/app/(main)/app-header.tsx:22-41`

**Interfaces:**
- Consumes: `WebUserRole` enum from `@/lib/api` (`ADMIN`, `QA`, `VOLUNTEER`).
- Produces: nothing new; internal behavior change only.

- [ ] **Step 1: Update `roleHome` and `safeNext` in login/page.tsx**

Replace lines 10-25:

```ts
const ROLE_HOME: Record<WebUserRole, string> = {
  [WebUserRole.ADMIN]: '/user-management',
  [WebUserRole.QA]: '/validate',
  [WebUserRole.VOLUNTEER]: '/qr-scanner',
};

const VOLUNTEER_FORBIDDEN_PREFIXES = ['/validate', '/compare', '/er-dashboard', '/user-management', '/etl-dashboard'];

function roleHome(role: WebUserRole): string {
  return ROLE_HOME[role] ?? '/qr-scanner';
}

function safeNext(next: string | null, user: SafeUser): string {
  if (!next) return roleHome(user.role);
  // Only allow same-origin absolute-ish paths starting with '/'
  if (next.startsWith('/') && !next.startsWith('//') && next !== '/login') {
    const forbidden =
      user.role === WebUserRole.ADMIN
        ? ['/validate', '/compare', '/er-dashboard', '/qr-scanner']
        : user.role === WebUserRole.QA
          ? ['/user-management', '/etl-dashboard', '/qr-scanner']
          : VOLUNTEER_FORBIDDEN_PREFIXES;
    if (forbidden.some((p) => next === p || next.startsWith(p + '/'))) {
      return roleHome(user.role);
    }
    return next;
  }
  return roleHome(user.role);
}
```

- [ ] **Step 2: Update `getNavItems` in app-header.tsx**

Replace lines 22-41:

```ts
function getNavItems(isVolunteer: boolean, isAdmin: boolean, isQA: boolean): NavItem[] {
  return [
    { href: '/results', label: 'Results' },
    { href: '/analytics', label: 'Analytics' },
    ...((isQA || isAdmin)
      ? [
          { href: '/validate', label: 'Validate' },
          { href: '/compare', label: 'Compare' },
          { href: '/er-dashboard', label: 'ER Dashboard' },
        ]
      : []),
    ...(isVolunteer ? [{ href: '/qr-scanner', label: 'ER Scanner' }] : []),
    ...(isAdmin
      ? [
          { href: '/user-management', label: 'User Management' },
          { href: '/etl-dashboard', label: 'ETL Dashboard' },
        ]
      : []),
  ];
}
```

Note: today ADMIN doesn't see Validate/Compare/ER Dashboard in nav (middleware
bounces them if visited). The block above now gates that group on
`isQA || isAdmin` — **but middleware still bounces ADMIN**, so keep the gate
`isQA`-only for the Validate/Compare/ER Dashboard group to avoid showing ADMIN
links they can't use:

```ts
    ...(isQA
      ? [
          { href: '/validate', label: 'Validate' },
          { href: '/compare', label: 'Compare' },
          { href: '/er-dashboard', label: 'ER Dashboard' },
        ]
      : []),
```

(Use this `isQA`-only variant — ADMIN nav stays Results/Analytics + admin links, exactly as today.)

- [ ] **Step 3: Typecheck + lint**

Run: `cd apps/web && npx tsc --noEmit && npx next lint`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/app/\(main\)/login/page.tsx apps/web/src/app/\(main\)/app-header.tsx
git commit -m "feat(web): Volunteer lands on /qr-scanner; nav shows only ER Scanner"
```

### Task 3: API — ER Dashboard drops VOLUNTEER

**Files:**
- Modify: `apps/api/src/modules/er-dashboard/er-dashboard.controller.ts:8`
- Test: `apps/api/src/modules/er-dashboard/__tests__/er-dashboard.controller.spec.ts:47-50`

**Interfaces:**
- Consumes: `@Roles` decorator + `RolesGuard` (existing).
- Produces: ER Dashboard controller `roles` metadata = `['QA']`.

- [ ] **Step 1: Update the failing test (TDD)**

In `er-dashboard.controller.spec.ts`, replace:

```ts
  it('class @Roles metadata includes VOLUNTEER and QA but not ADMIN', () => {
    const roles = Reflect.getMetadata('roles', ErDashboardController);
    expect(roles).toEqual(['VOLUNTEER', 'QA']);
  });
```

with:

```ts
  it('class @Roles metadata is QA only (Volunteer excluded from ER Dashboard)', () => {
    const roles = Reflect.getMetadata('roles', ErDashboardController);
    expect(roles).toEqual(['QA']);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd apps/api && npx jest er-dashboard --silent=false`
Expected: FAIL — `Expected: ["QA"]`, `Received: ["VOLUNTEER", "QA"]`.

- [ ] **Step 3: Update the controller**

In `er-dashboard.controller.ts` change:

```ts
@Roles(UserRole.VOLUNTEER, UserRole.QA)
```

to:

```ts
@Roles(UserRole.QA)
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd apps/api && npx jest er-dashboard --silent=false`
Expected: PASS (all 3 tests).

- [ ] **Step 5: Run the full API suite**

Run: `cd apps/api && npx jest`
Expected: all suites pass (mock-based specs run without DB; `itDb` specs skip silently).

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/modules/er-dashboard/
git commit -m "feat(api): ER Dashboard is QA-only; Volunteer excluded server-side"
```

### Task 4: Docs sync

**Files:**
- Modify: `docs/web.md` (Volunteer role descriptions)
- Modify: `docs/api.md` (ER Dashboard `@Roles`)
- Modify: `docs/DEV-SETUP.md:560`
- Modify: `docs/LOCAL-ROUTES.md` (role column)

**Interfaces:**
- Consumes: final behavior from Tasks 1-3.
- Produces: docs matching source.

- [ ] **Step 1: Update role/access lines**

- `docs/DEV-SETUP.md:560`: "Volunteers access `/qr-scanner` only; QA accesses `/validate`, `/compare`, `/er-dashboard`; Admins additionally access `/user-management` and `/etl-dashboard`."
- `docs/LOCAL-ROUTES.md`: `/validate` + `/compare` role column → `QA`; `/qr-scanner` → `VOLUNTEER`; `/er-dashboard` → `QA`.
- `docs/web.md`: Volunteer bullet (line ~22) and middleware redirect description (~line 212) — Volunteer → `/qr-scanner`.
- `docs/api.md`: ER Dashboard section `@Roles(VOLUNTEER, QA)` → `@Roles(QA)`.

- [ ] **Step 2: Verify no stale references**

Run: `rg -n "VOLUNTEER" docs/web.md docs/api.md docs/DEV-SETUP.md docs/LOCAL-ROUTES.md`
Expected: only new ER-Scanner-only phrasing.

- [ ] **Step 3: Commit**

```bash
git add docs/web.md docs/api.md docs/DEV-SETUP.md docs/LOCAL-ROUTES.md
git commit -m "docs: Volunteer role restricted to ER Scanner"
```

### Task 5: Manual verification walkthrough

**Files:** none (verification only)

- [ ] **Step 1: Build + run**

Run: `pnpm dev` (web + api). Log in as seeded accounts of each role.

- [ ] **Step 2: Volunteer checks**

- Login → lands `/qr-scanner`; nav shows Results, Analytics, ER Scanner only.
- Visit `/validate`, `/compare`, `/er-dashboard`, `/user-management` → all bounce to `/qr-scanner`.
- ER Scanner upload flow works (use `/sample-csv` fixtures if the flow asks for files).

- [ ] **Step 3: QA + ADMIN regression**

- QA: Validate/Compare/ER Dashboard load; `/qr-scanner` bounces to `/validate`.
- ADMIN: User Management/ETL Dashboard load; `/validate` bounces to `/user-management`.
- Anonymous: gated route → `/login?next=…`.

- [ ] **Step 4: Sample CSV smoke (optional)**

If scanner flow needs CSVs, use files from `/sample-csv` in the workspace root.

- [ ] **Step 5: No commit** (no code changed)
