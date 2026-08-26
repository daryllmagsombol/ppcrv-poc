# apps/web — Frontend UI

## System Context

The SQE-PPCRV Revamp is a cloud-native Philippine election monitoring platform built for PPCRV (Parish Pastoral Council for Responsible Voting), a citizen-volunteer election watchdog. It is a pnpm + Turborepo monorepo with three modules: `apps/etl` ingests PPCRV election-return CSVs and aggregates candidate votes into Hive-partitioned Parquet files, Redis analytics caches, and Postgres reference tables; `apps/api` is a NestJS service that serves those aggregates plus volunteer QR-scan validation and user administration over PostgreSQL/DuckDB/Redis; `apps/web` (this module) is the Next.js frontend providing public results, analytics dashboards, volunteer validation workflows, and admin tooling. The web app talks to the API exclusively over HTTP using cookie-based JWT auth.

## 1. Purpose & Responsibility

`apps/web` (`@pprcv/web`) is the sole user-facing surface of the system:

- **Public results browsing** — aggregated election results by geography (national → region → province → municipality → barangay → voting center) and contest (`src/app/results/page.tsx`).
- **Analytics dashboard** — reporting-completion choropleth map of the Philippines, vote-share charts, undervote rates (`src/app/analytics/page.tsx`).
- **Volunteer validation tools** — precinct list with validation status (`src/app/validate/page.tsx`) and QR-scan comparison of VCM (vote counting machine) election returns against DB results (`src/app/compare/page.tsx`), and scan-only election-return capture with no DB comparison (`src/app/qr-scanner/page.tsx`).
- **Admin user management** — create users, reset passwords, activate/deactivate accounts (`src/app/user-management/page.tsx`).

It holds no business logic of its own beyond presentation and scan orchestration; all aggregation and persistence happens in the API (see [api.md](api.md)).

## 2. Tech Stack

Source: `apps/web/package.json`

| Concern | Choice | Notes |
|---|---|---|
| Framework | Next.js `^15.5.0` (App Router) | `output: 'standalone'` in `next.config.ts` |
| Language | TypeScript `^5.7`, strict | path alias `@/*` → `./src/*` |
| UI runtime | React / React DOM `^19.0.0` | |
| Styling | Tailwind CSS `^3.4` + PostCSS | tokens-driven, see §8 |
| Charts | recharts `^3.9` | `src/app/analytics/components/vote-share-chart.tsx` |
| Maps | leaflet + react-leaflet | `src/app/analytics/components/map-view.tsx` |
| QR decoding | jsqr `^1.4` + native `BarcodeDetector` | `src/components/qr-scanner/use-qr-decoder.ts` |
| Lint | ESLint 9 flat config over `eslint-config-next` | `eslint.config.mjs` |

There are **no state-management or data-fetching libraries** (no React Query, Zustand, Redux, SWR, axios). All HTTP is raw `fetch()` inside client components.

## 3. Folder Structure

```
apps/web/
├── next.config.ts        # standalone output + dev rewrite /api/* → http://localhost:3001
├── tailwind.config.ts    # extends design tokens from src/design-tokens
├── eslint.config.mjs     # bans hardcoded hex colors outside design-tokens
├── Dockerfile            # multi-stage standalone build (node:20)
├── .env.example          # documents NEXT_PUBLIC_API_URL
├── public/
│   ├── ppcrv-logo.png    # header logo
│   └── analytics/data/{regions,provinces,cities}.json  # GeoJSON for leaflet map
└── src/
    ├── middleware.ts     # Edge middleware: cookie-based auth gating + role redirects
    ├── lib/api.ts        # central API client: fetch wrapper, typed interfaces, auth helpers
    ├── design-tokens/index.ts  # Figma-derived color/radius/shadow/typography tokens
    ├── components/password-field.tsx  # shared show/hide password input
    ├── components/category-progress.tsx  # shared per-category vote progress bars
    ├── components/scanned-qr-data-view.tsx  # shared parsed-QR receipt display
    ├── components/qr-scanner/         # shared QR scanner subsystem (used by /compare and /qr-scanner)
    └── app/              # App Router pages with colocated components/hooks/types
        ├── layout.tsx, globals.css, app-header.tsx, page.tsx      # shell + home
        ├── login/page.tsx                                          # login form
        ├── results/          # public results page + selection-panel/cascading-dropdown components
        ├── analytics/        # charts/map dashboard + hooks/use-analytics.ts + types.ts
        ├── validate/         # precinct list; [precinctId]/ = per-precinct scan records
        ├── compare/          # QR receipt comparison (scanner subsystem shared at src/components/qr-scanner)
        ├── qr-scanner/       # scan-only ER capture
        └── user-management/  # admin CRUD UI
```

There are no test files under `apps/web` — the frontend is excluded from coverage in Sonar (`.github/workflows/On-push.yml:60`; root AGENTS.md).

## 4. Communication with `/api`

### Base URL

- Env var: **`NEXT_PUBLIC_API_URL`** — the only env var referenced in web source.
  - Local dev: `http://localhost:3001` (see `.env.example`); also proxied via the rewrite in `next.config.ts` (`/api/:path*` → `http://localhost:3001/api/:path*`).
  - Production: leave unset to use same-origin `/api` (CloudFront two-origin pattern; documented in `.env.example`).
- Helper: `getApiBase()` in `src/lib/api.ts:64-66` returns `(process.env.NEXT_PUBLIC_API_URL || '') + '/api'`. Some pages duplicate this inline (`results/page.tsx:7-10`, `validate/page.tsx:6-9`, `compare/page.tsx:9-12`, `analytics/hooks/use-analytics.ts:6-8`).

### Central fetch wrapper

`apiJson<T>(path, opts)` in `src/lib/api.ts:85-127`: sends `credentials: 'include'` and JSON content type, parses body, throws `ApiError {status, body}` on non-ok, and on **401 clears the session cookie and hard-redirects to `/login?next=<current path>`**.

### Endpoints consumed

Auth/users (via `src/lib/api.ts`):

| Method | Path | Function |
|---|---|---|
| POST | `/auth/login` | `login(username, password)` |
| POST | `/auth/logout` | `logout()` |
| GET | `/auth/me` | `getCurrentUser()` |
| GET | `/users?page&limit` | `listUsers()` |
| POST | `/users` | `createUser(payload)` |
| PATCH | `/users/:id/reset-password` | `resetPassword()` |
| PATCH | `/users/:id/status` | `toggleUserStatus()` |

Results & geography:

| Method | Path | Used by |
|---|---|---|
| GET | `/results?level&contest&reg&prv&mun&brgy&vc&national_only` | `results/page.tsx:68` |
| GET | `/last-updated` | `results/page.tsx:49`, `analytics/page.tsx:53` |
| GET | `/regions` | `validate/page.tsx:321`, `results/components/selection-panel.tsx:68` |
| GET | `/regions/:reg/provinces` | `validate/page.tsx:331` |
| GET | `/regions/:reg/provinces/:prv/municipalities` | `validate/page.tsx:341` |
| GET | `/regions/.../municipalities/:mun/barangays` | `validate/page.tsx:351` |
| GET | `/barangays/:brgy/voting-centers?reg&prv&mun` | `selection-panel.tsx:160` |
| GET | `/contests?[reg&prv&mun]` | `selection-panel.tsx:78`, `use-analytics.ts:25` |

Validation & scans:

| Method | Path | Used by |
|---|---|---|
| GET | `/precincts?reg&prv&mun&brgy&validation_status&page&limit` | `validate/page.tsx:377` |
| GET | `/scan/precinct/:precinctId/records` — returns per-record `qr_parsed` + metadata (`report_hash`, `result_hash`, `registered_voters`, `ballots_counted`) | `validate/[precinctId]/page.tsx:70` |
| POST | `/scan/compare` — body `{precinct_id:'auto-detect', qr_raw_1..3}` | `compare/page.tsx:93-104` |
| POST | `/scan/parse` — body `{precinct_id:'auto-detect', qr_raw_1..3}` | `qr-scanner/page.tsx` |
| POST | `/scan/upload` — body `{precinct_id, qr_raw_1..3, qr_parsed, db_results, has_discrepancy, discrepancy_details, scanned_by}` | `qr-scanner/page.tsx` (`/compare` is visual-only — it no longer uploads) |

Analytics (`analytics/hooks/use-analytics.ts`):

| Method | Path |
|---|---|
| GET | `/analytics/geography-status` (+ drill-down `/regions/:reg`, `/regions/:reg/provinces/:prv`) |
| GET | `/analytics/vote-share?contest&reg&prv&mun` |
| GET | `/analytics/undervotes?contest&reg&prv&mun` |

Static GeoJSON (`public/analytics/data/*.json`) is fetched directly from the app itself by `map-view.tsx:63` — not from the API.

### Data contracts

Typed interfaces live in `src/lib/api.ts`: `SafeUser` (:6), `UserRow` (:17), `LoginResponse` (:32), `ListUsersResponse` (:36), `CreateUserPayload` (:44), `WebUserRole` (ADMIN | VOLUNTEER) (:1). Page-local types: `PrecinctRow`/`PrecinctData` (`validate/page.tsx:17-35`), `ResultsData`/`ContestGroup` (`results/page.tsx:12-25`), `ComparisonResult` (`compare/page.tsx:16-28`), analytics types (`analytics/types.ts`). These mirror server-side DTOs in the API — see [api.md](api.md) §4.

### Auth method

Cookie-based JWT set by the API (cookie names defined in `apps/api/src/modules/auth/auth.types.ts:50-51`):

- `pprcv_token` — httpOnly JWT (24h maxAge); never read by browser JS.
- `pprcv_session` — non-httpOnly base64 JSON `{loggedIn, role}` read by Edge middleware (`src/middleware.ts:14-23`) and cleared client-side on logout/401 (`lib/api.ts:75-78`).

Login performs a hard navigation via `globalThis.location.assign` to the role's home page to bypass the Router Cache (`login/page.tsx:74-79`); `AppHeader` re-fetches `/auth/me` on each pathname change (`app-header.tsx:300-323`). There is **no token refresh** — expiry surfaces as a 401, which triggers cookie clearing + redirect (§ above). Middleware deliberately cross-blocks ADMIN↔VOLUNTEER routes (`middleware.ts:59-81`).

## 5. State Management

Plain React only — `useState`/`useEffect`/`useRef` with no external store:

- Server state fetched ad hoc with `AbortController` cancellation and generation counters to discard stale responses (`validate/page.tsx:361-392`; `fetchGen` refs in `selection-panel.tsx:59-64`).
- Analytics state encapsulated in the custom hook `useAnalytics()` (`analytics/hooks/use-analytics.ts`).
- Auth/route gating derived from the session cookie in Edge middleware plus client checks in `app-header.tsx`.
- The QR scanner uses an explicit internal state machine (`components/qr-scanner/state-machine.ts`: idle→searching→acquiring→tracking→reacquire) driven by imperative refs to avoid per-frame re-renders (`components/qr-scanner/index.tsx:56-66`).

## 6. Local Dev Setup

```bash
# from repo root
pnpm install
pnpm dev            # turbo runs api (port 3001) + web (port 3000)

# or run just the web app
pnpm --filter @pprcv/web dev
```

- `dev` script runs **HTTPS on port 3000** with self-signed certs from repo-root `certs/` (`--experimental-https-key ../../certs/localhost-key.pem`). HTTPS is required because the QR scanner needs camera access.
- Env vars: only `NEXT_PUBLIC_API_URL=http://localhost:3001` (copy `.env.example` → `.env.local`; optional in dev due to the proxy rewrite).
- Requires the API running on port 3001 with its own dependencies (Postgres, Redis, DuckDB, ETL Parquet output) — see [api.md](api.md) §8 and [etl.md](etl.md) §7.
- Node >=20, pnpm >=9 (`root package.json` engines).

## 7. Build & Deployment

- `build`: `next build`; `start`: `next start`. Docker image built from `apps/web/Dockerfile`: multi-stage, builds with corepack pnpm inside the monorepo context (copies `packages/shared` manifests too), runtime is `node:20-alpine` serving the **standalone output** (`PORT=3000`, `CMD ["node","server.js"]`).
- CI: `.github/workflows/build-and-push-web.yml` — on push to `master` touching `apps/web/**`, builds linux/amd64 image, pushes to ECR as `ppcrv/prod-web:<sha7>`, then a gated deploy job promotes the tag via SSM `/ppcrv/prod/web-image-tag` and runs Terraform under `infra/terraform`. Auth via GitHub OIDC.
- Production routing uses a CloudFront two-origin pattern so the app can call same-origin `/api` (documented in `.env.example`; infra config lives in `infra/`).

## 8. Key Conventions (this codebase specifically)

- **App Router everywhere; every interactive page is a `'use client'` component** (`results/page.tsx:1`, `compare/page.tsx:1`, ...). Pages needing `useSearchParams` wrap content in `<Suspense>` (`login/page.tsx:47-52`, `compare/page.tsx:67-73`). MapView loads with `dynamic(..., { ssr: false })` (`analytics/page.tsx:13`).
- **Colocation**: route-specific components/hooks/types live beside the page (`results/components/`, `analytics/{components,hooks,types}`); truly shared code is minimal (`src/lib/api.ts`, `src/components/password-field.tsx`).
- **Naming**: kebab-case file names (`vote-share-chart.tsx`); hooks prefixed `use-*`; props typed `Readonly<{...}>` throughout (e.g. `qr-scanner/index.tsx:41`).
- **Design-token discipline**: `src/design-tokens/index.ts` is the single source of colors/radii/shadows ("Never hardcode a hex value"); Tailwind derives semantic classes from it (`bg-surface`, `text-title`, `rounded-card`, `chart-0..5`), and ESLint enforces the hex ban (`eslint.config.mjs:33-39`). Font is Open Sans via `next/font/google` (`layout.tsx:6-10`).
- **Fetching pattern**: raw fetch + AbortController + stale-generation counters + silent catch-to-empty fallbacks; cascading geography dropdowns are a repeated motif (`FilterSelect` in `validate/page.tsx:139-187`, `CascadingDropdown` in `results/components/cascading-dropdown.tsx`).
- **Error handling**: inline banners/cards with `role="alert"` (`login/page.tsx:132-136`, `compare/page.tsx:284-299`), loading overlays, empty states (`results/page.tsx:107-121`), camera-permission troubleshooting lists in the compare error state (`compare/page.tsx:290-326`). Abort errors always filtered by name.
- **Forms without a library**: controlled inputs with `<label htmlFor>` matching input ids (login page, user-management create form).
- **QR scanner subsystem** (`src/components/qr-scanner/`, shared by both `/compare` and `/qr-scanner`): dual decoder strategy (native `BarcodeDetector` first, jsQR fallback), rAF decode loop with steady-state back-off, canvas quad-tracking overlay, torch toggle; scanned receipts are classified into NATIONAL / PARTY LIST / Metadata slots via `classifyQr` (`components/qr-scanner/classify.ts`).
- **Browser-globals access via `globalThis`** (`globalThis.location.assign`, `globalThis.confirm`) rather than bare `window` — consistent with root AGENTS.md style rules.

## Related Modules

- [api.md](api.md) — the backend this app calls over HTTP. Contract: REST endpoints under `/api/*` (listed in §4 above), cookie-based JWT auth (`pprcv_token` / `pprcv_session` cookies), JSON bodies whose shapes mirror the DTOs documented in api.md §4.
- [etl.md](etl.md) — has **no direct interface with the web app**. Its Parquet/Redis/Postgres outputs are served indirectly through the API; the closest observable coupling is that new ETL runs change what `/api/results`, `/api/analytics/*`, and `/api/last-updated` return.
