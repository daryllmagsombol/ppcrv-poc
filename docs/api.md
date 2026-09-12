# apps/api — Backend Service

## System Context

This repository (`sqe-ppcrv-revamp`) is a pnpm + Turborepo monorepo for an election results
verification system: volunteers scan QR codes from vote-counting-machine receipts at precincts,
the scanned tallies are compared against official results, and the public can explore aggregated
results and reporting-rate analytics. It consists of three cooperating apps — `apps/etl` (a Python
pipeline that aggregates official CSV results into Parquet files and reference tables), `apps/api`
(this module, a NestJS service), and `apps/web` (a Next.js UI). `apps/api` is the system's single
backend: it authenticates users, serves results/analytics from ETL-produced Parquet (via DuckDB)
and Redis, provides the scan→compare→upload validation workflow, and exposes admin user
management.

## 1. Purpose & Responsibility

- Serve the public results explorer and analytics dashboards (geography drill-down, contests,
  vote share, reporting status).
- Implement the volunteer workflow: parse up to 3 scanned QR images/strings, auto-detect the
  precinct, compare scanned tallies against official results, flag discrepancies, and persist scan
  records with derived validation status.
- Admin: user CRUD, password resets, activation, and an audit log.
- Act as the read-side consumer of everything `apps/etl` produces (Parquet, ref tables, Redis
  keys, `parse_history`).

## 2. Tech Stack

Source: `apps/api/package.json`, `apps/api/nest-cli.json`, `apps/api/tsconfig.json`,
`apps/api/Dockerfile`.

| Concern | Choice |
|---|---|
| Framework | NestJS ^11 (Express platform) |
| Language | TypeScript, CommonJS, ES2021 target, `strict: true`, decorators enabled |
| Config | `@nestjs/config` — `ConfigModule.forRoot({ isGlobal: true })` (`app.module.ts:15`) |
| Auth | `@nestjs/jwt` (no passport), `@node-rs/argon2` (Argon2id), `cookie-parser` |
| Database | PostgreSQL via raw `pg` (`pg.Pool`) — **no ORM** |
| Cache | `ioredis` (`REDIS_URL`, optional — degrades to no-op) |
| DuckDB | At runtime the API **shells out to the `duckdb` CLI binary** (`execFile('duckdb', ['-json', '-c', sql])`); `@duckdb/node-api` is a devDependency used only by `scripts/seed-redis.ts` |
| Validation | `class-validator` + `class-transformer` via `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` |
| Tests | Jest 30 + ts-jest + `@nestjs/testing` |

`apps/api/Dockerfile` installs the DuckDB CLI v1.2.2 binary and copies `data/contest-names.json`.

## 3. Folder / Module Structure

Bootstrap: `src/main.ts` — CORS `origin: true, credentials: true`, `cookieParser()`, global
`ValidationPipe`, port `process.env.PORT || 3001` bound to `0.0.0.0`.

`src/app.module.ts` wires 11 feature modules (`src/modules/`):

| Module | Responsibility | Key files |
|---|---|---|
| `auth` | Login/logout/me, JWT-in-cookie auth, **global guards** (`APP_GUARD`: `JwtAuthGuard` then `RolesGuard`, `auth.module.ts:46-47`), Argon2 hashing, account lockout | `auth.service.ts`, `jwt-auth.guard.ts`, `password-hasher.ts` |
| `users` | ADMIN-only user CRUD + `user_audit_log`; boot-time DDL + default-admin seed | `users.service.ts:10-104` |
| `results` | Results + geography drill-down + contests, from DuckDB-over-Parquet with Redis caching (24h TTL + in-flight dedup); SSE push channel for result changes | `results.service.ts`, `results-cache.service.ts`, `events.controller.ts` |
| `scan` | QR-scan pipeline: parse, compare vs Parquet results, upload records, per-precinct status/records | `scan.service.ts` |
| `analytics` | Geography reporting status + vote share — Redis-first (ETL-seeded), DuckDB fallback | `analytics.service.ts` |
| `redis` | `@Global()` `RedisService` wrapping ioredis; graceful no-op when `REDIS_URL` unset; duplicate subscriber connection for `results:changed` pub/sub (`subscribeToResultsChanged`, `redis.service.ts:138-176`) | `redis.service.ts:10-28` |
| `precinct` | Paginated precinct list from `ref_precincts` with derived validation status | `precinct.service.ts:28-34` |
| `parse-history` | ETL run history from the `parse_history` Postgres table | `parse-history.service.ts` |
| `etl` | Admin ETL dashboard: presigned S3 uploads, manual run trigger (Lambda invoke), run status from Redis+ECS | `etl.service.ts`, `etl.types.ts` |
| `er-dashboard` | ER dashboard stats — precinct totals / electronic / complete-scanned counts (role-gated `VOLUNTEER`+`QA`); reuses the precinct module's `ParquetStatusService` | `er-dashboard.service.ts`, `er-dashboard.controller.ts:8-9` |
| `health` | `GET /healthz` | `health.controller.ts:7-10` |

Note: there is **no shared database module** — `AuthService`, `UsersService`, `ScanService`,
`PrecinctService`, `ParseHistoryService`, and `ErDashboardService` each construct their own
`pg.Pool` in their constructors (e.g. `auth.service.ts:43-48`). No global filters/interceptors are
registered.

## 4. Exposed Endpoints

Auth conventions: global `JwtAuthGuard` authenticates every route unless `@Public()`;
`@Roles(...)` enforces roles — ADMIN on `UsersController` and `EtlController`, `VOLUNTEER`+`QA`
on `ErDashboardController`, `VOLUNTEER` on `ScanController.parse`/`upload`.

### AuthController — `@Controller('api/auth')` (`auth.controller.ts:23`)

| Method | Path | Auth | Request | Response |
|---|---|---|---|---|
| POST | `/api/auth/login` | `@Public()` | `LoginDto`: `username` (3–50, `[a-zA-Z0-9_.-]`), `password` (1–128) (`login.dto.ts:3-12`) | `{ user: SafeUser }` (`auth.types.ts:26-29`); sets `pprcv_token` (httpOnly JWT) + `pprcv_session` (JS-readable base64 `{role, loggedIn}`) |
| POST | `/api/auth/logout` | JWT | — | `{ loggedOut: true }` |
| GET | `/api/auth/me` | JWT | — | `SafeUser` or 401 |

### UsersController — `@Controller('api/users')` — all `@Roles(ADMIN)` (`users.controller.ts:28`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/users` | query `page`, `limit` | `{ rows: UserRow[], total, page, limit, totalPages }` |
| POST | `/api/users` | `CreateUserDto`: username, email, first_name, last_name, middle_initial?, password (≥12), role? `ADMIN\|VOLUNTEER\|QA` (defaults to `VOLUNTEER`) | created user row |
| PATCH | `/api/users/:id/reset-password` | `{ new_password }` ≥12 | `{ reset: true }`; bumps `token_version` (revokes sessions), audits `RESET_PASSWORD` |
| PATCH | `/api/users/:id/status` | `{ is_active: boolean }` | `{ is_active }`; deactivation bumps `token_version`, audits `ACTIVATE`/`DEACTIVATE` |

### ResultsController — `@Controller('api')`, class-level `@Public()` (`results.controller.ts:9-11`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/results` | `ResultQueryDto`: `level` (required: national/region/province/municipality/barangay/precinct), optional `reg`, `prv`, `mun`, `brgy`, `vc`, `pc`, `contest`, `national_only='true'` | `{ level, filters, contests: [{ code, name, category, totalVotes, candidates: [{rank,name,party,votes,percentage}], totals: {votesCast, overVotes, underVotes} }] }` (`results-response.dto.ts`) |
| GET | `/api/regions` | — | `string[]` |
| GET | `/api/regions/:reg/provinces` | — | `string[]` |
| GET | `/api/regions/:reg/provinces/:prv/municipalities` | — | `string[]` |
| GET | `/api/regions/:reg/provinces/:prv/municipalities/:mun/barangays` | — | `string[]` |
| GET | `/api/barangays/:brgy/voting-centers` | required query `reg`, `prv`, `mun` (400 otherwise) | `string[]` (pollplace names) |
| GET | `/api/contests` | query `reg?`, `prv?`, `mun?`, `brgy?` (validates ancestor-chain completeness, `results.service.ts:162-178`) | `{ code, name, category }[]` |

All results routes are cached in Redis keyed `results:cache:v{version}:...` (version from Redis
`results:version`, default 1) with 24h TTL and in-flight request dedup
(`results-cache.service.ts:49-118`).

### ScanController — `@Controller('api/scan')`, JWT required (`scan.controller.ts:7`). `parse` and `upload` additionally require the `VOLUNTEER` role (`@Roles(VOLUNTEER)`, `scan.controller.ts:24,30`); `compare`, `history`, `precinct-status`, and `precinct/:id/records` are open to any authenticated user

| Method | Path | Request | Response |
|---|---|---|---|
| POST | `/api/scan/compare` | `ScanCompareDto`: `precinct_id` (or `'auto-detect'`), `qr_raw_1?..3?` | `ComparisonResult` (`interfaces.ts:40-55`): precinct_id, geography fields, `qr_parsed: ContestResult[]`, `qr_metadata?`, `db_results`, `has_discrepancy`, `discrepancy_details[]`, `warning?` |
| POST | `/api/scan/parse` | same DTO | `ParseResult` (`interfaces.ts:57-69`) — parsing only, no DB comparison |
| POST | `/api/scan/upload` | `ScanUploadDto`: precinct_id, geography?, `qr_raw_1..3?`, `qr_parsed?`, `db_results?`, `has_discrepancy?`, `discrepancy_details?`, `scanned_by?` (ignored — see below) | `{ id, uploaded: true, validation_status: 'Partial'\|'Yes', scan_count }`; any number of scans per precinct is allowed, but the 2 most recent records must be scanned by 2 different volunteers: `scanned_by` is stamped server-side from the JWT session (`req.user.username`), and a 409 `ConflictException` ("This precinct was already scanned by you. Pass the QR codes to another volunteer for the second scan.") is returned when the requesting user already appears in the precinct's latest 2 records. The check runs inside a transaction guarded by `pg_advisory_xact_lock(hashtext(precinct_id))` so concurrent uploads cannot race past it; legacy rows with `scanned_by` = `'Volunteer'`/`NULL` are treated as no owner. After commit, the persisted discrepancy is refreshed server-side (`DiscrepancyStatusService.refreshForPrecinct`) from the stored scan records and the current Parquet results — the client's `db_results` payload is stored with the record but does not drive the persisted flag |
| GET | `/api/scan/history?limit=` | — | recent `scan_records[]` (default 50) |
| GET | `/api/scan/precinct-status/:id` | — | `{ scan_count, validation_status }` (0→'No', 1→'Partial', ≥2→'Yes', `scan.service.ts:15-19`) |
| GET | `/api/scan/precinct/:id/records` | — | `{ precinct_id, geography…, db_results: ContestResult[] \| null, scan_records: [...] }` — `scan_records` limited to the 2 most recent scans per precinct (older records remain in `scan_records` for audit via `/api/scan/history`); `db_results` is one live parquet (DuckDB) query for the precinct shared by all scan records — `null` when the precinct has no parquet rows or the DuckDB query fails; 404 if precinct not in `ref_precincts` |

### AnalyticsController — `@Controller('api/analytics')`, `@Public()` (`analytics.controller.ts:6-8`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/analytics/geography-status` | — | `{ name, totalPrecincts, reportedPrecincts, completionRate }[]` |
| GET | `/api/analytics/geography-status/regions/:reg` | — | province status array |
| GET | `/api/analytics/geography-status/regions/:reg/provinces/:prv` | — | municipality status array |
| GET | `/api/analytics/vote-share` | `contest?`, `reg?`, `prv?`, `mun?` | `{ contest, contestName, totalVotes, candidates: [{name, party, votes, percentage}] }`; empty result on Redis miss (`analytics.service.ts:217-222`) |

### PrecinctController — `@Controller('api/precincts')`, `@Public()` (`precinct.controller.ts:6-8`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/precincts` | `reg?`, `prv?`, `mun?`, `brgy?`, `search?` (ILIKE on acm_id), `validation_status?` (comma-separated multi-select — see below), `discrepancy?` (`YES`\|`NO` — see below), `page?`, `limit?` | `{ rows, total, page, limit, totalPages }`; scan status derived by LEFT JOIN on scan counts, electronic status from `precinct_parquet_status`, discrepancy from `precinct_discrepancy_status` (see below) |

`GET /api/precincts` status contract (`precinct.controller.ts`, `precinct.service.ts`):

- `validation_status?` — comma-separated multi-select filter. Valid values:
  `NONE` (scan_count = 0), `PARTIAL` (scan_count = 1), `COMPLETE`
  (scan_count ≥ 2), `WITH_ELECTRONIC` (has Parquet data), `NO_ELECTRONIC`
  (no Parquet data), `NO_DATA` (no scans and no Parquet data). Values are
  OR'd within their group — scan-count statuses (NONE/PARTIAL/COMPLETE,
  with NO_DATA treated as part of the scan group) and electronic statuses
  (WITH/NO_ELECTRONIC) — and the groups are AND-composed (intersection).
  Example: `?validation_status=PARTIAL,WITH_ELECTRONIC` = 1 scan AND has
  Parquet data; `?validation_status=PARTIAL,COMPLETE` = 1 or ≥2 scans.
- `discrepancy?` — optional filter (`YES`\|`NO`), AND-composed with the other
  filters: `YES → d.has_discrepancy = true`, `NO → d.has_discrepancy = false`
  on the persisted table.
- Each row additionally carries `scan_count`, `has_electronic`,
  `transmission_status` (`Complete` when the precinct has Parquet data, else
  `No Data`), and `discrepancy` (`Yes` when any scan record disagrees with
  the current Parquet results, `No` when scanned + electronic and fully
  agreeing, `No Data` otherwise). Both the `discrepancy` display value and
  the `discrepancy?` filter read from the persisted table
  `precinct_discrepancy_status (precinct_id, has_discrepancy, computed_at)`;
  absence of a row means `No Data`. Values are refreshed on scan upload
  (immediate server-side recompute for that precinct from the stored scan
  records and the current Parquet results — client-supplied `db_results`
  are not trusted) and by a background chunked sweep triggered when the
  Parquet signature changes; unswept rows keep their last-known value. `PageEnrichmentService`-style
  per-page live DuckDB computation no longer runs on this endpoint — the
  display values are SQL CASEs joined from the status tables.
- Backing table `precinct_parquet_status (precinct_id, has_electronic)` is
  created at API boot and lazily refreshed (one DuckDB `DISTINCT` query)
  whenever the Parquet directory mtime changes; a failed refresh keeps the
  previous contents and retries on the next request.

### ErDashboardController — `@Controller('api/er-dashboard')`, class-level `@Roles(VOLUNTEER, QA)` (`er-dashboard.controller.ts:8-9`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/er-dashboard` | query `reg?`, `prv?`, `mun?` (exact name matches on `ref_precincts.reg_name`/`prv_name`/`mun_name`, AND-composed) | `{ totalPrecincts, electronicPrecincts, completeScannedPrecincts }` (`er-dashboard.service.ts:6-10`) — total precincts from `ref_precincts`, electronic = joined to `precinct_parquet_status.has_electronic = true` (refreshed via `ensureFresh()` first), complete-scanned = precincts with ≥2 rows in `scan_records` |

> ADMINs are deliberately excluded by the class-level `@Roles(VOLUNTEER, QA)` — mirroring the web
> middleware, which bounces admins off `/er-dashboard` to `/user-management` (see [web.md](web.md)
> §4.3).

### EtlController — `@Controller('api/etl')` — all `@Roles(ADMIN)` (`etl.controller.ts:14-17`)

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/etl/capabilities` | — | `{ uploadsEnabled, runsEnabled }` (both from `ETL_ACTIONS_ENABLED`) |
| POST | `/api/etl/upload-url` | `UploadUrlDto`: `file` (`results`\|`precincts`\|`candidates`\|`parties`\|`contest`), `target` (`uploads`\|`ref`) | `{ url, key, expiresIn: 900 }` presigned S3 PUT; key comes from a server-side whitelist (`uploads/results.csv`, `uploads/precincts.csv`, `ref/{results,precincts,candidates,parties,contest}.csv` — never client input, `etl.types.ts:53-61`) |
| POST | `/api/etl/run` | `RunJobDto`: `jobType` (`aggregate`\|`ref_load`) | `{ jobId, jobType, taskArn }` — invokes the ETL trigger Lambda (`ETL_TRIGGER_LAMBDA_NAME`) with the given `job_type`; **409** when the per-type Redis trigger lock is held, **502** on Lambda/unexpected trigger failure |
| GET | `/api/etl/status[?jobId=]` | query `jobId?` (latest job when omitted) | `{ jobId, jobType, status, phase, phaseHistory, ecsState, stopCode, exitCode, taskArn, startedAt, updatedAt }` — assembled from Redis `etl:jobs` list + `etl:job:<id>` hash + ECS `DescribeTasks`; **404** when no matching job |

`upload-url` and `run` throw **403** when `ETL_ACTIONS_ENABLED !== 'true'` (local/dev mode;
Terraform sets it `true` in prod — see §8). `capabilities` always answers so the web dashboard can
show its local-mode banner.

### ParseHistoryController + Health

| Method | Path | Auth | Response |
|---|---|---|---|
| GET | `/api/last-updated` | `@Public()` | `{ updatedAt, filename, hash, rowCount, version } \| null` |
| GET | `/api/parse-history?limit=` | `@Roles(ADMIN)` | `ParseRecord[]` (default 20) |
| GET | `/healthz` | `@Public()` | `{ status: 'ok' }` |
| GET | `/api/events/results` | `@Public()` | SSE stream — named `results` events (`data: {"version":<n>}`, initial + on every ETL publish) and 25 s `ping` heartbeats; source: Redis pub/sub `results:changed` (`events.controller.ts`) |

> This endpoint is public with no per-IP concurrency cap; abuse would exhaust ALB/API sockets
> (a 503 connection cap is a deferred follow-up — clients fall back to polling on any failure).

## 5. Consumers

### Consumed by `apps/web`

Central client: `apps/web/src/lib/api.ts` — `apiJson()` fetches `(NEXT_PUBLIC_API_URL || '')+'/api'`
with `credentials: 'include'`, redirecting to `/login` on 401 (`api.ts:64-127`). Cross-checked
consumers:

| Endpoint | Web consumer |
|---|---|
| `/api/auth/*`, `/api/users*` | `apps/web/src/lib/api.ts:129-190` (login, header, user-management) |
| `/api/scan/compare` | `apps/web/src/app/(main)/compare/page.tsx` |
| `/api/scan/parse`, `/api/scan/upload` | `apps/web/src/app/(main)/qr-scanner/page.tsx` |
| `/api/scan/precinct/:id/records` | `apps/web/src/app/(main)/validate/[precinctId]/page.tsx` |
| `/api/results`, geography drill-down, `/api/contests` | `results/page.tsx`, `results/components/selection-panel.tsx`, `validate/page.tsx` |
| `/api/precincts` | `validate/page.tsx` |
| `/api/er-dashboard` | `apps/web/src/app/(main)/er-dashboard/hooks/use-er-dashboard.ts:8,63` |
| `/api/analytics/*` | `analytics/hooks/use-analytics.ts:75-131` |
| `/api/last-updated` | `results/page.tsx:49` |
| `/api/events/results` | `dedicated-contest-page.tsx` (EventSource, 30 s polling fallback) |
| `/api/etl/*` (capabilities, upload-url, run, status) + `/api/parse-history` | `apps/web/src/app/(main)/etl-dashboard/page.tsx` via `lib/api.ts:254-280`; uploads then PUT directly to S3 with the presigned URL (`apps/web/src/lib/s3-upload.ts`) |

Not consumed by web: `/api/scan/history`, `/api/scan/precinct-status/:id`,
`/healthz`. Full frontend detail: [docs/web.md](web.md) §4.

### Consumes from `apps/etl`

No HTTP or queue between ETL and API — integration is via **shared Parquet files, shared Postgres
tables, and shared Redis keys**:

1. **Parquet files (primary results data).** The ETL writes Hive-partitioned Parquet at 6 levels
   (`national`→`precinct`) to `apps/etl/output/` locally, or to EFS `/mnt/parquet/current` in
   cloud (Terraform sets `PARQUET_BASE_PATH` to the `current` symlink, mounted read-only into the
   API task — `infra/terraform/modules/fargate-api/main.tf:235-237,271-273`). The API queries it
   by shelling out: `execFile('duckdb', ['-json', '-c', sql])` over globs
   `${PARQUET_BASE_PATH}/{level}/**/*.parquet` — `results.service.ts:62-81,142,224`;
   `analytics.service.ts:74`; `scan.service.ts:582`.
2. **Redis keys.** The ETL's final phase runs `apps/api/scripts/seed-redis.ts` (vendored into the
   ETL image, `apps/etl/Dockerfile:34`), which writes `analytics:geo:*` and vote-share keys and
   `INCR results:version` (`seed-redis.ts:459-461`), then `PUBLISH results:changed <version>` on
   Redis pub/sub (`seed-redis.ts:463-466`). The API reads these
   (`analytics.service.ts:183-224`) and version-keys its results cache off `results:version`
   (`results-cache.service.ts:26-28`); the SSE endpoint `GET /api/events/results`
   (`events.controller.ts:20`) forwards each `results:changed` publish to connected browsers.
3. **Postgres.** The ETL's `scripts/load_ref_data.py` creates/loads `ref_parties`, `ref_contests`,
   `ref_precincts`, `ref_candidates`; the API reads `ref_precincts`
   (`scan.service.ts:143-147,325-329,558-562`; `precinct.service.ts:28-34`) and `ref_candidates`
   for QR position-name resolution (`scan.service.ts:642-671`). The ETL also inserts
   `parse_history` rows; the API reads them for `/api/last-updated`.

Full pipeline detail: [docs/etl.md](etl.md) §3 and §6.

## 6. Data Layer

- **PostgreSQL** — raw `pg.Pool`, no ORM. Six independent pools (auth, users, scan, precinct,
  parse-history, er-dashboard). Env: `PGHOST` (default localhost), `PGDATABASE` (default
  `pprcv_local`), `PGUSER` (default `$USER`/`postgres`).
- **No migrations directory.** Schema is created via **boot-time DDL** in `onModuleInit()`:
  `users` + `user_audit_log` (`users.service.ts:10-104`, incl. one-time default-admin seed),
  `scan_records` + index + `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` migrations
  (`scan.service.ts:49-97`), `parse_history` (`parse-history.service.ts:23-52`). The `ref_*`
  tables are created by the ETL, not the API.
- **Redis** — ioredis, lazy-connect, all calls degrade to empty/no-op if `REDIS_URL` unset
  (`redis.service.ts:10-28,46-57`).
- **DuckDB (CLI subprocess)** over Parquet for results/scan/analytics queries. Caveat:
  `results.service.ts` interpolates values into SQL strings with quote-doubling (`esc()`,
  `results.service.ts:49-51,194-196`) rather than parameter binding; `scan.service.ts` pipes SQL
  via stdin instead (`scan.service.ts:571-586`).
- `apps/api/scripts/seed-redis.ts` is the ETL-side seeder (run inside the ETL container).

## 7. Auth / Authorization

Cookie-session JWT flow (no passport):

1. **Login** (`POST /api/auth/login`, public): generic errors to prevent username enumeration
   (`auth.service.ts:70-75`); inactive accounts rejected; 5 failed attempts → 30-min lockout
   (`auth.service.ts:82-118`, constants `auth.types.ts:54-56`); Argon2id verification with OWASP
   params (`password-hasher.ts:4-9`); signs JWT `{sub, role, tv: token_version}` (24h default).
2. **Cookies** (`auth.service.ts:156-166`): `pprcv_token` — httpOnly JWT, `secure` in prod,
   sameSite=lax; `pprcv_session` — non-httpOnly base64 `{role, loggedIn}` used by the web
   middleware (see [web.md](web.md) §4.3).
3. **Request auth**: `JwtAuthGuard` is a global `APP_GUARD` (`auth.module.ts:46`). It honors
   `@Public()` metadata, extracts `pprcv_token`, and `AuthService.verifyToken` verifies the JWT,
   **re-loads the user from Postgres**, rejects inactive users, and rejects tokens whose `tv` ≠
   current `token_version` — so password reset / deactivation revokes existing sessions
   (`jwt-auth.guard.ts:25-45`, `auth.service.ts:141-152`).
4. **Authorization**: `RolesGuard` (global) reads `@Roles(...)` metadata and throws
   `ForbiddenException('Insufficient role')` (`jwt-auth.guard.ts:52-69`). Three roles:
   `ADMIN`, `VOLUNTEER`, `QA` (`auth.types.ts:1-5`); the `users.role` CHECK constraint
   `('ADMIN','VOLUNTEER','QA')` is migrated idempotently at boot for pre-existing databases
   (`users.service.ts:41-46,82`). Access matrix:

   | Routes | Access |
   |---|---|
   | `/api/users/*`, `/api/etl/*`, `/api/parse-history` | `@Roles(ADMIN)` |
   | `/api/er-dashboard` | `@Roles(VOLUNTEER, QA)` |
   | `/api/scan/parse`, `/api/scan/upload` | `@Roles(VOLUNTEER)` |
   | `/api/scan/compare`, `/api/scan/history`, `/api/scan/precinct-status/:id`, `/api/scan/precinct/:id/records`, `/api/auth/logout`, `/api/auth/me` | any authenticated user (JWT) |
   | `/api/auth/login`, `/api/results`, geography drill-down, `/api/contests`, `/api/analytics/*`, `/api/precincts`, `/api/last-updated`, `/api/events/results`, `/healthz` | `@Public()` |
5. **Secrets**: `JWT_SECRET` required ≥32 chars in production (SSM/Secrets Manager per the error
   message in `auth.module.ts:10-31`); dev fallback is an ephemeral random secret with a warning.
   Default admin credentials come from `DEFAULT_ADMIN_USERNAME`/`DEFAULT_ADMIN_PASSWORD`
   (`users.service.ts:79-80`).

## 8. Local Dev Setup

```bash
pnpm install          # repo root
pnpm dev              # turbo dev — api (nest start --watch, port 3001) + web together
```

- Scripts (`apps/api/package.json:5-11`): `dev` = `nest start --watch`, `build` = `nest build`,
  `start` = `node dist/main`, `test` = `jest --coverage`.
- Runtime requirements: a local `duckdb` CLI binary on PATH; Postgres; Redis optional.
- No migration commands — DDL auto-applies on boot (§6). Ref tables come from the ETL:
  `python3 apps/etl/scripts/load_ref_data.py`, and Parquet from
  `python3 apps/etl/scripts/run_aggregation.py sample-csv/results.csv sample-csv/precincts.csv apps/etl/output/`
  (see [etl.md](etl.md) §7). Optionally seed Redis: `npx ts-node apps/api/scripts/seed-redis.ts`
  (needs `REDIS_URL`, optionally `CSV_PATH`).

### Environment variables

| Var | Default / notes |
|---|---|
| `PORT` | 3001 |
| `PGHOST`, `PGDATABASE`, `PGUSER` | `localhost`, `pprcv_local`, `$USER`/`postgres` |
| `REDIS_URL` | unset → Redis features no-op / fall back to DuckDB |
| `PARQUET_BASE_PATH` | defaults to repo-relative `apps/etl/output` (`results.service.ts:62-64`) |
| `CONTEST_NAMES_PATH` | `data/contest-names.json` |
| `JWT_SECRET` | required ≥32 chars in prod |
| `JWT_EXPIRES_IN` | `24h` |
| `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_PASSWORD` | seed the default admin on first boot |
| `ETL_S3_BUCKET` | ETL bucket the presigned upload URLs point at (`upload-url`) |
| `ETL_TRIGGER_LAMBDA_NAME` | trigger Lambda invoked by `POST /api/etl/run` |
| `ETL_ACTIONS_ENABLED` | default `false`; Terraform sets `true` in prod — gates `upload-url`/`run` (403 otherwise) |
| `ECS_CLUSTER` | cluster for ECS `DescribeTasks` (run status) |
| `AWS_REGION` | AWS region for the S3 / Lambda / ECS clients |

Documented in `apps/api/.env.example`.

## 9. Error Handling Conventions

- **No custom exception filters** (no `@Catch`/`ExceptionFilter`/`APP_FILTER`/`@UseFilters`
  anywhere) — responses use Nest's default `{ statusCode, message, error }` shape.
- Validation: global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`
  (`main.ts:11`), re-applied per controller.
- Standard Nest exceptions mapped to semantics: 401 `UnauthorizedException` (deliberately generic
  login errors), 403 `ForbiddenException` (RolesGuard), 400 `BadRequestException` (malformed
  queries, DuckDB failures, geo ancestor-chain gaps), 404 `NotFoundException` (unknown user/
  precinct), 400 with friendly messages for
  PG unique-violations in `createUser` (`users.service.ts:159-168`).
- **Graceful degradation over 500s**: Redis unavailable → DuckDB fallback or empty analytics
  results (`analytics.service.ts:172-179,217-222`); cache-write failures logged as warnings
  (`results-cache.service.ts:64-68`); DuckDB failures → `BadRequestException` or empty arrays.

### Tests

`__tests__/` directories adjacent to source (~21 spec files). Mock-only unit tests mock `pg`/
`ioredis` at module top and instantiate services directly; controller tests use
`Test.createTestingModule` with `useValue` providers. Integration tests use the `itDb()` pattern —
probe DB reachability in `beforeAll` and silently skip when Postgres is down, wrapping each test
in a transaction that ROLLBACKs (e.g. `auth.service.spec.ts:55-82`). See root `AGENTS.md`.

## Related Modules

- **[apps/web](web.md)** — primary consumer. Contract: HTTP `/api/*` (route table §4); cookie-JWT
  auth where the API sets both `pprcv_token` (httpOnly, enforced by guards) and `pprcv_session`
  (JS-readable, used only by the web's `src/middleware.ts` for navigation gating). Web-side
  response-type interfaces (e.g. `ResultsData`, `ComparisonResult`) must stay in sync with this
  module's DTOs — there is no shared types package.
- **[apps/etl](etl.md)** — upstream data producer, no runtime code dependency. Contract: (a)
  Hive-partitioned Parquet at `PARQUET_BASE_PATH/{level}/contest_code=…/*.parquet` queried via the
  DuckDB CLI (`results.service.ts`, `scan.service.ts`); (b) Postgres tables `ref_precincts`,
  `ref_candidates`, `ref_contests`, `ref_parties`, `parse_history` created/loaded by ETL scripts;
   (c) Redis keys `analytics:geo:*`, vote-share keys, and `results:version` written by
   `apps/api/scripts/seed-redis.ts` (executed by the ETL as its final phase), which invalidates the
   results cache; each run also publishes `results:changed <version>`, which the API's SSE
   endpoint `GET /api/events/results` pushes to connected browsers.
