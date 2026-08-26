# apps/api — Backend Service

## System Context

The SQE-PPCRV Revamp is a cloud-native Philippine election monitoring platform built for PPCRV (Parish Pastoral Council for Responsible Voting), a citizen-volunteer election watchdog. It is a pnpm + Turborepo monorepo with three modules: `apps/etl` ingests PPCRV election-return CSVs and aggregates candidate votes into Hive-partitioned Parquet files, Redis analytics caches, and Postgres reference tables; `apps/api` (this module) is a NestJS service that serves those aggregates plus volunteer QR-scan validation and user administration over PostgreSQL/DuckDB/Redis; `apps/web` is the Next.js frontend providing public results, analytics dashboards, volunteer validation workflows, and admin tooling. The web app talks to this API exclusively over HTTP using cookie-based JWT auth.

## 1. Purpose & Responsibility

`apps/api` (`@pprcv/api`) is the system's only HTTP surface:

- **Serves aggregated election results** (by national/region/province/municipality/barangay/precinct level, contests, vote share, undervotes, reporting status) computed from Parquet files produced by the ETL (`modules/results`, `modules/analytics`).
- **Supports volunteer validation**: compares scanned VCM QR-code election returns against DB results and persists scan records (`modules/scan`).
- **Auth & user administration** for volunteers and admins (`modules/auth`, `modules/users`).
- **Reference lookups** — precincts (`modules/precinct`) and ETL run history / last-updated info (`modules/parse-history`).

It performs no ingestion of raw CSVs itself — that is the ETL's job (see [etl.md](etl.md)).

## 2. Tech Stack & Framework

Source: `apps/api/package.json`

| Concern | Choice |
|---|---|
| Framework | NestJS `^11` on Express (`@nestjs/platform-express`) |
| Language | TypeScript `^5.7`, CommonJS output |
| Postgres | `pg ^8.14` via raw `pg.Pool` — **no ORM** |
| Cache/analytics | `ioredis ^5.11` |
| Auth | `@nestjs/jwt` (no passport), `@node-rs/argon2` for Argon2id hashing |
| Validation | `class-validator` + `class-transformer` via global ValidationPipe |
| Cookies | `cookie-parser` |
| Config | `@nestjs/config` |
| Testing | Jest 30 + ts-jest + `@nestjs/testing`; `@duckdb/node-api` used only by the seed script |

Notably absent: Swagger/OpenAPI, TypeORM/Prisma, BullMQ. Runtime DuckDB access is done by **shelling out to the DuckDB CLI**, not the node API (see §6).

## 3. Folder / Module Structure

Entry points: `src/main.ts`, `src/app.module.ts`. All feature code lives under `src/modules/<name>` with per-module `{name}.module.ts`, `{name}.controller.ts`, `{name}.service.ts`, `dto/`, and `__tests__/`.

| Directory | Purpose |
|---|---|
| `modules/results` | Election results queries against Parquet via DuckDB CLI + Redis-cached layer (`results-cache.service.ts`) |
| `modules/analytics` | Geography reporting status, vote share, undervotes — Redis-first, DuckDB fallback |
| `modules/scan` | Volunteer QR-scan validation: compare vs DB results, persist scan records |
| `modules/auth` | JWT cookie auth, global guards, roles, password hashing (`password-hasher.ts`) |
| `modules/users` | Admin CRUD for users + audit log; seeds default admin and creates DDL on boot |
| `modules/precinct` | Paginated precinct reference lookup (`ref_precincts` table) |
| `modules/parse-history` | ETL run history (`parse_history` table), `/api/last-updated` |
| `modules/redis` | Global ioredis client wrapper (lazy client from `REDIS_URL`, cache helpers) |
| `modules/health` | `GET /healthz` liveness probe |

There are no global `guards/`, `entities/`, or migration directories — guards live in `modules/auth`, and schema is created with inline DDL (see §6).

## 4. Exposed Endpoints

Bootstrap (`src/main.ts`): no global prefix/versioning — each controller declares its own `@Controller('api/...')` path (except health). CORS: `origin: true, credentials: true`. Global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`. Port `process.env.PORT || 3001`, bound to `0.0.0.0`. All routes below were extracted from controller decorators.

### ResultsController — `modules/results/results.controller.ts` (@Public)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/results?level=&contest=&reg=&prv=&mun=&brgy=&vc=&pc=&national_only=` | Aggregated results grouped by contest/candidate at the given level. `pc` (8-digit precinct code) filters the `precinct` level to a single clustered precinct's votes |
| GET | `/api/regions` | Distinct region names |
| GET | `/api/regions/:reg/provinces` | Provinces in region |
| GET | `/api/regions/:reg/provinces/:prv/municipalities` | Municipalities in province |
| GET | `/api/regions/:reg/provinces/:prv/municipalities/:mun/barangays` | Barangays in municipality |
| GET | `/api/barangays/:brgy/voting-centers?reg&prv&mun` | Voting centers in barangay |
| GET | `/api/contests?reg&prv&mun&brgy` | Contest list filtered by geography |

Request DTO: `ResultQueryDto` (`dto/result-query.dto.ts`) — `level` required enum of 6 levels; optional geo filters, numeric `contest`, `national_only='true'`. Response shape (`dto/results-response.dto.ts`): `{ level, filters, contests[] }` where each contest is `{ code, name, category, totalVotes, candidates[{rank,name,party,votes,percentage}], totals{votesCast,overVotes,underVotes} }`.

### AnalyticsController — `modules/analytics/analytics.controller.ts` (@Public)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/analytics/geography-status` | Region-level reporting completion |
| GET | `/api/analytics/geography-status/regions/:reg` | Province status within region |
| GET | `/api/analytics/geography-status/regions/:reg/provinces/:prv` | Municipality status |
| GET | `/api/analytics/vote-share?contest&reg&prv&mun` | Vote share per candidate (`contest` must match `/^\d{8}$/` — `dto/vote-share-query.dto.ts`) |
| GET | `/api/analytics/undervotes?contest&reg&prv&mun` | Undervote/overvote rates |

Response types defined in `analytics.service.ts:8-49` (e.g. `RegionStatus{name,totalPrecincts,reportedPrecincts,completionRate}`).

### AuthController — `modules/auth/auth.controller.ts`
| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | @Public | Login; sets JWT cookies; returns `{user}` |
| POST | `/api/auth/logout` | authed | Clears auth cookies |
| GET | `/api/auth/me` | authed | Current SafeUser |

DTO: `LoginDto` (`dto/login.dto.ts`).

### ScanController — `modules/scan/scan.controller.ts` (authenticated — no `@Public()`)
| Method | Path | Purpose |
|---|---|---|
| POST | `/api/scan/compare` | Parse up to 3 raw QR strings, compare vs DB results, flag discrepancies. DB results are queried per `precinct_code` (clustered precinct), so comparisons are against that precinct's own votes, not the poll-place cluster total |
| POST | `/api/scan/parse` | Parse up to 3 raw QR strings (VCM/JSON formats), resolve position numbers to candidate names, extract metadata + geography. **No** DB results query, no discrepancy computation — used by the /qr-scanner page |
| POST | `/api/scan/upload` | Persist a validated scan record (max 2 per precinct → 409) |
| GET | `/api/scan/history?limit=` | Recent scan records (default 50) |
| GET | `/api/scan/precinct-status/:id` | `{scan_count, validation_status}` |
| GET | `/api/scan/precinct/:id/records` | All scan records for a precinct (incl. `qr_parsed`, `report_hash`, `result_hash`, `registered_voters`, `ballots_counted` per record) |

Response interfaces (`ComparisonResult`, `ContestResult`, `Discrepancy`, `VcmMetadata`) in `scan/interfaces.ts`.

### PrecinctController — `modules/precinct/precinct.controller.ts` (@Public)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/precincts?reg&prv&mun&brgy&search&validation_status&page&limit` | Paginated precinct list |

### ParseHistoryController — `modules/parse-history/parse-history.controller.ts` (@Public)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/last-updated` | Latest successful parse `{updatedAt,filename,hash,rowCount,version}` or null |
| GET | `/api/parse-history?limit=20` | ETL run history rows |

### UsersController — `modules/users/users.controller.ts` (authenticated, all `@Roles(ADMIN)`)
| Method | Path | Purpose |
|---|---|---|
| GET | `/api/users?page&limit` | Paginated user list |
| POST | `/api/users` | Create user (+audit log) |
| PATCH | `/api/users/:id/reset-password` | Reset password; bumps `token_version` |
| PATCH | `/api/users/:id/status` | Activate/deactivate (deactivate bumps `token_version`) |

### HealthController — `modules/health/health.controller.ts` (@Public)
| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | Liveness → `{status:'ok'}` |

No OpenAPI spec exists; the list above is exhaustive as of current source.

## 5. Consumers & Data Producers

- **Consumed by `apps/web` over HTTP** (base URL `NEXT_PUBLIC_API_URL`, `credentials: 'include'`): all endpoints listed in §4 except `/api/parse-history` and `/api/scan/history` have web callers — including `/api/scan/parse`, called by the /qr-scanner page — see [web.md](web.md) §4.
- **Fed by `apps/etl` — but not over HTTP.** The ETL writes Parquet files (default local location `apps/etl/output`), Postgres reference tables (`ref_*`), and Redis analytics keys; the API reads all three directly:
  - Parquet: `results.service.ts:62-64`, `analytics.service.ts:216`, and `scan.service.ts:21` resolve `PARQUET_BASE_PATH` (defaults to `apps/etl/output`).
  - Redis: keys seeded by the ETL job are served first by `analytics.service.ts`.
  - Postgres: `ref_precincts` read by `precinct.service.ts:53,63`; `ref_candidates` used by `scan.service.ts:108,171`.
- The API has **no CSV-ingestion endpoints**. Its own offline ingestion script is `scripts/seed-redis.ts`: computes analytics aggregates from Parquet via `@duckdb/node-api`, writes `analytics:*` Redis keys, increments `results:version` to invalidate the results cache, and optionally records a `parse_history` row. (The ETL container runs this same script as its final step — see [etl.md](etl.md) §5.)

Postgres tables written by the API itself: `users`, `user_audit_log` (`users.service.ts` DDL :10-38); `scan_records` plus a boot-time migration of `ref_precincts.is_validated → validation_status` and `ADD COLUMN IF NOT EXISTS` metadata columns `report_hash`, `result_hash`, `registered_voters`, `ballots_counted` (`scan.service.ts`) — the metadata columns are extracted server-side from the scanned VCM metadata QR (`parseMetadataQr` on `qr_raw_1..3`) during `upload()`, so both `/compare` and `/qr-scanner` uploads populate them; `parse_history` (`parse-history.service.ts:23-34`).

## 6. Data Layer

Three stores, all accessed without an ORM:

1. **DuckDB CLI subprocess → Parquet files** (primary results store). SQL strings executed via `execFileAsync('duckdb', ['-json','-c', sql])` (`results.service.ts:81-84,224`) or piped through stdin with `execFileSync('duckdb', ['-json'], { input })` (`scan.service.ts:467-471`, `analytics.service.ts:79-85` — stdin is used explicitly to avoid shell interpolation). Values quote-escaped via `esc()`. The production image pins DuckDB CLI v1.2.2 (`apps/api/Dockerfile:40-48`).
2. **PostgreSQL (`pg.Pool`)** — reference/transactional data. Connection config duplicated per service constructor: `{ host: PGHOST||'localhost', database: PGDATABASE||'pprcv_local', user: PGUSER||... }` (`auth.service.ts:43-48`, `users.service.ts:46-51`, etc.). Schema managed by **inline `CREATE TABLE IF NOT EXISTS` DDL run in `onModuleInit`** — there is **no migration tooling**; "running migrations" means starting the app.
3. **Redis (`ioredis`)** — cache + pre-computed analytics serving (`modules/redis/redis.service.ts:10-28`). Keys: `analytics:geo:*`, `analytics:votes:{contest}:{level}[:geo]`, `analytics:undervotes:*`, `analytics:contests` hash, `results:version`, and results cache entries `results:cache:v{n}:*` with 86400s TTL plus an in-flight stampede guard (`results-cache.service.ts:49-78`). If `REDIS_URL` is unset, analytics fall back to DuckDB.

## 7. Auth / Authorization

- **Strategy:** stateless JWT delivered as httpOnly cookie `pprcv_token`, plus JS-readable `pprcv_session` base64 blob `{loggedIn, role}` used by the web middleware for redirects (`auth.service.ts:27-33,156-166`; cookie names in `auth.types.ts:50-51`). No session store, no passport.
- **Guards** registered globally via `APP_GUARD` (`auth.module.ts:46-47`):
  - `JwtAuthGuard` (`jwt-auth.guard.ts:18-46`) — verifies cookie signature, loads user, rejects inactive users and tokens whose `token_version` doesn't match the DB (revocation on password reset/deactivation). Skips handlers marked `@Public()` (`public.decorator.ts`).
  - `RolesGuard` (`jwt-auth.guard.ts:52-69`) — enforces `@Roles(...)` metadata (`roles.decorator.ts`). Roles: `ADMIN | VOLUNTEER` (`auth.types.ts:1-4`); only the users controller uses `@Roles(ADMIN)`.
- **Login hardening** (`auth.service.ts:63-137`): anti-enumeration generic errors, account lockout after 5 failed attempts for 30 min (`MAX_FAILED_ATTEMPTS`/`LOCKOUT_MS` in `auth.types.ts:54-56`), `last_login_at` update, multi-device-preserving `token_version` policy.
- **Hashing:** Argon2id with OWASP parameters m=19456/t=2/p=1 (`password-hasher.ts`).
- **Secrets:** `JWT_SECRET` must be ≥32 chars in production or boot fails; dev auto-generates an ephemeral secret per restart. `JWT_EXPIRES_IN` defaults to `24h` (`auth.module.ts` `ensureJwtSecret()` :10-39). Cookie `secure` flag tied to `NODE_ENV=production`.

## 8. Local Dev Setup

```bash
# prerequisites: Node >=20, pnpm >=9, PostgreSQL >=16 (:5432), Redis >=7 (:6379),
# DuckDB CLI >=1.0 on PATH, and ETL-generated Parquet in apps/etl/output
pnpm install
pnpm --filter @pprcv/api dev        # nest start --watch, port 3001

# optional: seed Redis analytics manually
npx ts-node apps/api/scripts/seed-redis.ts    # requires REDIS_URL
```

Env vars (documented in `.env.example` and `docs/DEV-SETUP.md`):

| Var | Default | Used by |
|---|---|---|
| `PORT` | `3001` | `main.ts:13` |
| `PGHOST` / `PGDATABASE` / `PGUSER` (+`PGPASSWORD` via pg) | `localhost` / `pprcv_local` / OS user | every service's Pool |
| `REDIS_URL` | unset → DuckDB fallback | `redis.service.ts:11` |
| `PARQUET_BASE_PATH` | `apps/etl/output` | results/analytics/scan services |
| `CONTEST_NAMES_PATH` | `data/contest-names.json` | `results.service.ts:68` |
| `JWT_SECRET` / `JWT_EXPIRES_IN` | ephemeral dev secret / `24h` | `auth.module.ts` |
| `NODE_ENV` | — | cookie `secure` flag, secret enforcement |
| `DEFAULT_ADMIN_USERNAME` / `DEFAULT_ADMIN_PASSWORD` | seeded on first boot (`users.service.ts:79-80`) | first-run admin |

There are no migration or seed npm scripts — DDL runs automatically on boot. No docker-compose exists in the repo despite README mentions; deployment is Docker (`apps/api/Dockerfile`, port 3001) + Terraform under `infra/terraform/`.

## 9. Error Handling Conventions

- **No custom exception filters exist** (repo-wide grep found none in `apps/api/src`). Error responses use Nest's built-in shape: `{ statusCode, message, error }`.
- Errors raised as framework exceptions: `BadRequestException` for query failures wrapped as e.g. `'Failed to query election results'` (`results.service.ts:86-88`) and incomplete geo chains (:164-178); `UnauthorizedException`/`ForbiddenException` from guards; `ConflictException` `'Precinct already fully validated'` (`scan.service.ts:145`); `NotFoundException` (`users.service.ts`, `scan.service.ts:225`).
- Request validation errors come from class-validator messages via the global `ValidationPipe({ whitelist, forbidNonWhitelisted })` (`main.ts:11`).
- Logging uses Nest's built-in `Logger` (`users.service.ts:42`, `redis.service.ts`, `results-cache.service.ts`, ...); startup failures logged in `main.ts:21-23`.

## 10. Testing

Jest config inline in `package.json` (:40-62): `rootDir: src`, `testRegex .*\.spec\.ts$`, coverage always collected to `../coverage` excluding `main.ts`, `app.module.ts`, `*.module.ts`. Tests are mock-based unit tests colocated in per-module `__tests__/` (per root AGENTS.md): e.g. `auth/__tests__/jwt-auth.guard.spec.ts`, `results/__tests__/results-cache.service.spec.ts`, `scan/__tests__/scan.service.spec.ts`, `redis/__tests__/redis.service.spec.ts`. Patterns: external modules (`pg.Pool`) mocked at construction; env vars like `PARQUET_BASE_PATH` pointed at fixtures; controllers tested thin via `@nestjs/testing`. No live-service integration tests in this app.

## Related Modules

- [web.md](web.md) — primary consumer. Contract: REST JSON endpoints under `/api/*` (§4 above); auth via `pprcv_token`/`pprcv_session` cookies sent with `credentials:'include'`; response shapes mirror web-side types in `apps/web/src/lib/api.ts` and page-local interfaces.
- [etl.md](etl.md) — upstream data producer, no HTTP coupling. Contract: (1) Hive-partitioned Parquet under `PARQUET_BASE_PATH` (default `apps/etl/output`) read via the DuckDB CLI; (2) Redis `analytics:*` keys and the `results:version` counter written by the seed step; (3) Postgres `ref_parties`/`ref_contests`/`ref_precincts`/`ref_candidates` tables loaded by `load_ref_data.py`; (4) `parse_history` rows recording each ETL run.
