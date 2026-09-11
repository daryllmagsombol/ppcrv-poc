# DEV-SETUP

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Node.js | ≥22 | `node --version` |
| pnpm | ≥9 | `pnpm --version` |
| Python | ≥3.9 | `python3 --version` (macOS/Linux) or `python --version` (Windows) |
| pip | — | `pip --version` |
| DuckDB CLI | ≥1.0 | `duckdb --version` |
| PostgreSQL | ≥16 | `psql --version` |
| Redis | ≥7 | `redis-cli ping` |

> **Platform note:** On Windows, use `python` instead of `python3` in all commands below. On macOS/Linux, use `python3`.

**Install DuckDB CLI:**

```bash
# macOS
brew install duckdb

# Linux — download from https://duckdb.org/docs/installation/

# Windows — download from https://duckdb.org/docs/installation/ and add to PATH
```

**Google Drive:** Download `results.csv` (2 GB) and place it at `sample-csv/results.csv`. The file is gitignored — you need to obtain it separately.

> **Two `results.csv` formats.** The ETL auto-detects the schema at run time:
> - **Legacy (national):** column 3 is `CANDIDATE_NAME` (the candidate's name inline).
> - **BARMM:** column 3 is `CANDIDATE_CODE` (a foreign key into `candidates.csv`). This format **requires** passing `--candidates sample-csv/candidates.csv` to the aggregation step, otherwise it raises `ValueError: candidates.csv is required when the results CSV uses CANDIDATE_CODE`.

---

## Project Structure

```
pprcv-poc/
├── apps/
│   ├── api/                        # NestJS backend
│   │   └── src/
│   │       └── modules/results/
│   │           ├── dto/            # DTOs with class-validator
│   │           ├── __tests__/      # Jest tests (19 tests)
│   │           ├── results.service.ts    # DuckDB CLI queries
│   │           └── results.controller.ts # REST endpoints
│   │
│   ├── etl/                        # ETL pipeline
│   │   ├── src/etl/
│   │   │   ├── aggregator.py       # Multi-level aggregation
│   │   │   ├── models.py           # Dataclass models
│   │   │   ├── processor.py        # Simple aggregation
│   │   │   └── schema.py           # CSV schema detection (CANDIDATE_NAME vs CANDIDATE_CODE)
│   │   ├── scripts/
│   │   │   ├── run_aggregation.py        # CLI entry point
│   │   │   ├── load_ref_data.py          # Postgres loader
│   │   │   ├── run_etl_job.py            # Cloud orchestrator
│   │   │   └── generate-contest-names.mjs
│   │   ├── tests/                  # Pytest
│   │   │   └── fixtures/
│   │   ├── output/                 # Generated Parquet (gitignored)
│   │   ├── .env.example
│   │   └── pyproject.toml
│   │
│   └── web/                        # Next.js frontend
│       └── src/app/results/
│           └── components/         # SelectionPanel, ResultsTable, etc.
│
├── data/
│   └── contest-names.json          # Contest name lookup
│
├── sample-csv/                     # Source CSV files
│   ├── candidates.csv              # 2.2 MB
│   ├── contest.csv                 # 326 KB
│   ├── parties.csv                 # 16 KB
│   ├── precincts.csv               # 10 MB
│   └── results.csv                 # 2 GB (gitignored, download separately)
│
├── docs/
│   ├── v1/ v2/ v3/                 # Architecture docs by version
│   ├── superpowers/                # Design specs & plans
│   ├── CHANGES.md
│   └── DEV-SETUP.md
│
├── package.json                    # Turborepo root
├── pnpm-workspace.yaml
└── turbo.json
```

---

## Quick Start

```bash
# 1. Clone and install dependencies
pnpm install
pip install duckdb pytest pyarrow psycopg2-binary python-dotenv

# 2. Configure Postgres connection
cp apps/etl/.env.example apps/etl/.env          # macOS/Linux
# copy apps\etl\.env.example apps\etl\.env       # Windows
# Edit apps/etl/.env — set PGUSER to your system username

# Windows: also configure the API .env for Postgres auth (see note below)
# copy apps\api\.env.example apps\api\.env
# Edit apps\api\.env — set PGUSER, PGPASSWORD

# 3. Scaffold reference database
python3 apps/etl/scripts/load_ref_data.py
# Use --fresh to drop + reload (required when swapping datasets, e.g. BARMM):
# python3 apps/etl/scripts/load_ref_data.py --fresh

# 4. Regenerate the contest-name lookup (reads sample-csv/contest.csv)
node apps/etl/scripts/generate-contest-names.mjs

# 5. (Optional) Install & start Redis for fast analytics
brew install redis && brew services start redis
echo "REDIS_URL=redis://localhost:6379" >> apps/api/.env

# 6. Run ETL aggregation + seed Redis (full CSV)
#    --candidates is REQUIRED when results.csv uses CANDIDATE_CODE (BARMM).
#    --refresh wipes stale Parquet from a previous dataset.
bash scripts/run-aggregation-and-seed.sh \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv \
  --refresh

# For dev iteration (100k rows, ~5s), add --sample 100000:
# bash scripts/run-aggregation-and-seed.sh \
#   sample-csv/results.csv \
#   sample-csv/precincts.csv \
#   apps/etl/output \
#   --candidates sample-csv/candidates.csv --sample 100000

# If you don't use Redis, run aggregation directly:
# python3 apps/etl/scripts/run_aggregation.py \
#   sample-csv/results.csv \
#   sample-csv/precincts.csv \
#   apps/etl/output \
#   --candidates sample-csv/candidates.csv --refresh

# Windows — bash wrapper doesn't work, run Python directly:
# python apps/etl/scripts/run_aggregation.py sample-csv/results.csv sample-csv/precincts.csv apps/etl/output --candidates sample-csv/candidates.csv --refresh --sample 100000

# 7. Start API + Frontend
pnpm dev
```

> **Windows note:** PostgreSQL on Windows requires password auth. Add `PGPASSWORD=your_password_here` to both `apps/etl/.env` and `apps/api/.env`. Without it, the API crashes on startup with `SASL: SCRAM-SERVER-FIRST-MESSAGE: client password must be a string`.

Open http://localhost:3000/results in your browser.

---

## 0. Data States (Initial / Prepared / Live)

The webapp runs in one of three data states depending on what has been loaded:

| State | Reference data (`ref_*`) | Results (Parquet + Redis) | What the UI/API does |
|---|---|---|---|
| **1. Initial (clean slate)** | ✗ none | ✗ none | App boots, pages render but return empty (`contests: []`, no regions). For verifying empty-state handling or starting a new dataset. |
| **2. Prepared (scaffolded)** | ✓ loaded | ✗ none | Scans / validate / precinct lookups work off `ref_*` tables, but results page & analytics are empty. For QA-ing scan flows before vote data arrives. |
| **2b. Prepared + zero-vote geography** | ✓ loaded | ✓ aggregated, **all votes = 0** | Regions / provinces / contests / candidates all load, but every vote count is zero. For UI work against real-looking data when no results CSV is available. |
| **3. Live (fully loaded)** | ✓ loaded | ✓ aggregated + cached | Full dashboard: regions, contests, results, analytics from Parquet/Redis. |

**How to reach each state:**

**One-shot script (recommended):**

```bash
# Prepared + zero-vote geography (reset + ref load + zero-vote build)
python apps\etl\scripts\load_zero_vote_state.py                  # Windows
python3 apps/etl/scripts/load_zero_vote_state.py                 # macOS/Linux

# Live state — reset + aggregate a real partial-transmission snapshot
python apps\etl\scripts\load_zero_vote_state.py --live sample-csv\barmm-50-results.csv

# Fast dev iteration on either
python apps\etl\scripts\load_zero_vote_state.py --sample 100000
```

`load_zero_vote_state.py` is a shortcut for the manual steps below (Redis FLUSHDB →
TRUNCATE `scan_records`/`precinct_parquet_status`/`parse_history` → delete
`apps/etl/output` + `apps/api/.parquet_status` → ref load → contest names →
aggregation). Stop `pnpm dev` first — a running API can re-create state mid-reset.
If Redis is running but `redis-cli` is not in PATH, `pip install redis` so the
script can flush it via redis-py. After a `--live` aggregation it also auto-seeds
Redis (`npx ts-node apps/api/scripts/seed-redis.ts`) when `REDIS_URL` is
configured, so the cached analytics path matches the DuckDB fallback — skip with
`--no-seed`. Flags: `--no-clean` (build only), `--no-redis`, `--no-geo`
(reset only, keep `apps/etl/output`).

**Manual commands:**

| To reach | Commands |
|---|---|
| Initial | No-data reset steps 1–4 in §0b (skip step 5) |
| Prepared | Initial + `load_ref_data.py --fresh` + `node apps/etl/scripts/generate-contest-names.mjs` |
| Prepared + zero-vote geography | Prepared + two commands below (zero-vote results.csv) |
| Live | Prepared + `run_aggregation.py` (see "Populate data later" below) |

### Zero-vote results (visible regions before real vote data)

`sample-csv/results.csv` is 2 GB and gitignored — you may not have it. A synthetic
**zero-vote results file** makes regions / contests / candidates render while keeping
every count at 0:

```bash
# 1. Generate sample-csv/results-zero.csv (real precincts x real candidates, votes=0)
python apps\etl\scripts\generate_zero_vote_results.py          # Windows
python3 apps/etl/scripts/generate_zero_vote_results.py         # macOS/Linux

# 2. Aggregate it — same command as a normal run, but on results-zero.csv
python apps\etl\scripts\run_aggregation.py sample-csv\results-zero.csv sample-csv\precincts.csv apps\etl\output --candidates sample-csv\candidates.csv --refresh   # Windows
python3 apps/etl/scripts/run_aggregation.py sample-csv/results-zero.csv sample-csv/precincts.csv apps/etl/output --candidates sample-csv/candidates.csv --refresh   # macOS/Linux

# Optional: shrink the file for fast iteration (first N precincts only)
#   add --limit-precincts 200 to step 1
```

Notes:
- `results-zero.csv` is generated (~90 MB) and gitignored — regenerate any time.
- Takes ~15 s to aggregate; produces `Total votes (national): 0`.
- Keep `ref_*` tables loaded from the **real** CSVs (the zero file must not be used with `load_ref_data.py` — candidate positions should come from the real `results.csv`).
- **No Redis here on purpose**: Redis only serves the analytics layer, and zero-vote analytics would be all zeros anyway. Results pages read Parquet directly and work without Redis (DuckDB fallback). Seed Redis (`bash scripts/seed-redis.sh`) only when you reach the Live state with real vote data.
- **Analytics show 0% transmission on purpose**: a zero-vote guard (in `analytics.service.ts` and `seed-redis.ts`) treats Parquet nodes with `SUM(votes) = 0` as *not reported*, so the geo-tree/map never show a misleading 100%. Transmission % becomes real once a dataset with actual votes is aggregated.
  - Why `reported_votes` exists in geo-status queries: `reported_precincts` only measures row *presence* in Parquet (a zero-vote build rows-counts like full transmission); `reported_votes` (`SUM(total_votes)` per geo node) is the discriminator that distinguishes placeholder data from real transmission — 0 tallies ⇒ report 0%, regardless of row count.

---

## 0b. Initial State / No-Data Mode

**Goal:** reach the **Initial (clean slate)** state — no results CSV loaded, empty results, empty scan/parse history. The API and frontend degrade gracefully and just show empty data (no ETL run needed).

> All commands run from the **repo root**. On Windows use `python` (not `python3`).
> Database name comes from `apps/etl/.env` / `apps/api/.env` (`PGDATABASE`, default `pprcv_local`).

1. **Stop the API and web** (`Ctrl+C` on `pnpm dev`) so nothing re-creates state mid-reset.

2. **Flush Redis** (if running) — clears the analytics cache:

   ```bash
   redis-cli FLUSHDB
   ```

3. **Truncate transactional tables in Postgres** — clears scans, parquet-status cache and parse history (keeps auth users + ref data):

   ```bash
   psql -h localhost -U postgres -d pprcv_local -c "TRUNCATE scan_records, precinct_parquet_status, parse_history;"
   ```

4. **Remove generated Parquet output** — this is what `/api/results` reads; no files = empty results:

   ```powershell
   # Windows (PowerShell)
   Remove-Item -Recurse -Force apps\etl\output
   Remove-Item -Force apps\api\.parquet_status -ErrorAction SilentlyContinue
   ```

   ```bash
   # macOS/Linux
   rm -rf apps/etl/output
   rm -f apps/api/.parquet_status
   ```

5. **(Optional) Reload reference data** — parties / contests / precincts / candidates. Not a results CSV; only needed if ref tables are empty or you swapped datasets:

   ```bash
   python apps\etl\scripts\load_ref_data.py --fresh        # Windows
   python3 apps/etl/scripts/load_ref_data.py --fresh       # macOS/Linux
   ```

6. **Restart:**

   ```bash
   pnpm dev
   ```

### What you should see

- Results page: empty contest results (API returns `{ contests: [] }` when Parquet is missing).
- ETL dashboard: "Local mode — uploads and runs are disabled".
- API startup: `Redis unavailable — using DuckDB fallback` (or available, but empty).

> Reference tables (`ref_*`) and the `users` table are intentionally **kept** — resetting them requires re-loading ref CSVs / re-seeding the admin.

### What each piece of state is

| State | Where | Cleared by |
|---|---|---|
| Aggregated results (Parquet) | `apps/etl/output/` | Step 4 |
| Analytics cache | Redis `analytics:*` keys | Step 2 (FLUSHDB) |
| Scan records | Postgres `scan_records` | Step 3 |
| Parquet-status cache | Postgres `precinct_parquet_status` + `apps/api/.parquet_status` | Steps 3–4 |
| Parse history | Postgres `parse_history` | Step 3 |
| Reference data | Postgres `ref_parties`, `ref_contests`, `ref_precincts`, `ref_candidates` | Step 5 (`--fresh`) only |
| Auth users | Postgres `users`, `user_audit_log` | never (by design) |

### Quick reset cheatsheet

| Want to… | Command |
|---|---|
| Clear results only | Delete `apps\etl\output` |
| Clear scans + history | `TRUNCATE scan_records, parse_history;` |
| Full no-data reset | Follow the 6 steps above |
| Wipe ref data too | `load_ref_data.py --fresh` |
| Wipe prod-like everything | See [infra/RESET-RUNBOOK.md](../infra/RESET-RUNBOOK.md) |

---

## 1. Database Scaffold (PostgreSQL)

Sets up a local Postgres database with reference data (parties, contests, precincts, candidates).

### Install & start PostgreSQL

```bash
# macOS
brew install postgresql@16
brew services start postgresql@16

# Windows — download from https://www.postgresql.org/download/windows/ and add bin/ to PATH

# Verify
psql -U $(whoami) -d postgres -c "SELECT 1"       # macOS/Linux
# psql -U %USERNAME% -d postgres -c "SELECT 1"    # Windows (cmd)
```

### Create database

```bash
createdb pprcv_local
```

### Configure connection

```bash
cp apps/etl/.env.example apps/etl/.env            # macOS/Linux
# copy apps\etl\.env.example apps\etl\.env         # Windows
```

Default `.env`:

```
PGHOST=localhost
PGDATABASE=pprcv_local
PGUSER=daryllmagsombol
```

Change `PGUSER` to match your system username (`whoami`). On macOS, your system user is usually already a Postgres superuser — no password needed.

### Load reference data

```bash
python3 apps/etl/scripts/load_ref_data.py
```

Expected output:

```
Created tables (first run)
Loaded rows:
  ref_parties: 339
  ref_contests: 5645
  ref_precincts: 93629
  ref_candidates: 41647
```

Re-run with `--fresh` to drop and reload:

```bash
python3 apps/etl/scripts/load_ref_data.py --fresh
```

> **Swapping datasets (e.g. loading BARMM):** the loader skips silently when
> `ref_parties` already has rows (`already_loaded`), so **always pass `--fresh`**
> after replacing the files in `sample-csv/`. Expected row counts are dataset
> dependent (national ≈ 339 parties / 5645 contests / 93629 precincts /
> 41647 candidates; BARMM ≈ 291 parties / 38 contests / 5212 precincts /
> 147 candidates).

---

## 2. ETL Pipeline (apps/etl)

Aggregates the 2 GB results CSV into per-level Parquet files that the API queries.

### Install

```bash
pip install duckdb pytest pyarrow psycopg2-binary python-dotenv
```

### Run aggregation

Full run (24M rows):

```bash
python3 apps/etl/scripts/run_aggregation.py \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv
```

Dev iteration (100k rows, ~5s):

```bash
python3 apps/etl/scripts/run_aggregation.py \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv --sample 100000
```

Use `--refresh` to wipe the output directory first (clean slate after code changes):

```bash
python3 apps/etl/scripts/run_aggregation.py \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv --refresh
```

**With Redis seeding:** Use the wrapper script to run aggregation and seed Redis in one step:

```bash
bash scripts/run-aggregation-and-seed.sh \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv
```

Passes all flags through (`--sample`, `--refresh`, `--candidates`, etc.). Skips seeding if `REDIS_URL` is not set.

### `--candidates` and the two results formats

The ETL inspects the `results.csv` header to decide how to resolve the candidate:

| Column 3 | Format | `--candidates` flag |
|---|---|---|
| `CANDIDATE_NAME` | Legacy national | optional (ignored) |
| `CANDIDATE_CODE` | BARMM | **required** — the pipeline joins `candidates.csv` (on `CONTEST_CODE` + `CANDIDATE_CODE`) to resolve `candidate_name` |

The Parquet output always exposes `candidate_name`, so `seed-redis.ts` and the
API are unaffected by which format the source CSV uses. If `CANDIDATE_CODE` is
present and `--candidates` is omitted, aggregation fails with
`ValueError: candidates.csv is required when the results CSV uses CANDIDATE_CODE`.

> **When testing the BARMM dataset**, remember to also:
> 1. `python3 apps/etl/scripts/load_ref_data.py --fresh` (reload reference tables), and
> 2. `node apps/etl/scripts/generate-contest-names.mjs` (the bundled `contest-names.json`
>    only contains national contest codes — BARMM codes like `01395000`, `01807001`
>    render as raw codes until it is regenerated), and
> 3. pass `--refresh` to the aggregation so stale national partitions are wiped.

### DuckDB configuration

The aggregator reads the following environment variables (all optional, with
sane defaults):

| Env var | Default | Description |
|---|---|---|
| `DUCKDB_WRITE_THREADS` | `1` | Threads for the aggregation + Parquet write. `1` writes **one Parquet file per contest partition**; raise to `2` for a faster full run (more files). |
| `DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES` | `100000` | Max open partition files during the Hive-partitioned `COPY`. Low values fragment each partition into many tiny files. |
| `DUCKDB_MEMORY_LIMIT` | `6GB` | DuckDB `memory_limit`. |
| `DUCKDB_TEMP_DIR` | `<output>/_duckdb_temp` | DuckDB spill directory. |

The full run takes ~1m 40s with `DUCKDB_WRITE_THREADS=2`; the default of 1
write thread runs slightly slower but writes one Parquet file per contest
partition.

### Verify

```bash
ls apps/etl/output/national/contest_code=*/data_0.parquet
# → e.g. output/national/contest_code=00399000/data_0.parquet
```

Six level directories are created:

```
apps/etl/output/
├── national/
├── region/
├── province/
├── municipality/
├── barangay/
└── precinct/
```

### Tests

```bash
cd apps/etl && pytest tests/ -v
# → 52 passed
```

---

## 3. Backend (apps/api)

NestJS API that queries Parquet files via DuckDB CLI.

### How it runs

`pnpm dev` from project root starts both the API and frontend via Turborepo. The API starts automatically — no separate command needed.

### Configuration

| Env var | Default | Description |
|---|---|---|
| `PORT` | `3001` | API listen port |
| `PARQUET_BASE_PATH` | `apps/etl/output` | Path to Parquet output |
| `REDIS_URL` | *(not set)* | Redis connection string for analytics serving layer. When set, analytics are served from Redis instead of DuckDB. |
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001/api` | Frontend → API URL (set in web env) |

The Parquet path resolves relative to the project root. If you moved `output/` elsewhere, set `PARQUET_BASE_PATH`.

### Redis Analytics Serving Layer (Optional)

When `REDIS_URL` is configured, the API serves analytics from Redis instead of querying Parquet via DuckDB — providing sub-millisecond responses for the public dashboard. Without Redis, the API falls back to DuckDB (slower but works without any extra setup).

#### Install & start Redis

```bash
# macOS
brew install redis
brew services start redis

# Verify
redis-cli ping   # → PONG
```

#### Configure

Add to `apps/api/.env`:

```
REDIS_URL=redis://localhost:6379
```

#### Seed the cache

The recommended way is the wrapper script, which auto-detects `REDIS_URL` from `apps/api/.env` and chains aggregation + seeding:

```bash
bash scripts/run-aggregation-and-seed.sh \
  sample-csv/results.csv \
  sample-csv/precincts.csv \
  apps/etl/output \
  --candidates sample-csv/candidates.csv
```

To seed Redis manually (e.g. after changing only the `.env` or re-running ETL without the wrapper):

```bash
bash scripts/seed-redis.sh
```

Expected output: `Loaded X total Redis keys (including contest hash).`

Re-run the seed script whenever the ETL generates fresh Parquet files.

#### Behavior

On startup the API logs either:
- `Redis available — serving analytics from Redis`
- `Redis unavailable — using DuckDB fallback`

When Redis is running but unseeded, analytics endpoints return empty data — make sure to run the seed script after ETL.

### Authentication

The API now requires authentication for protected routes (`/api/scan/*`, `/api/users/*`, `/api/auth/logout`, `/api/auth/me`). Public routes (`/api/results`, `/api/regions`, `/api/contests`, `/api/analytics/*`, `/api/precincts`) remain open for the public dashboard.

| Env var | Required | Default | Description |
|---|---|---|---|
| `JWT_SECRET` | yes (production) | auto-generated in dev | HMAC secret for signing JWT auth cookies |
| `JWT_EXPIRES_IN` | no | `7d` | JWT lifetime |
| `DEFAULT_ADMIN_USERNAME` | no | `admin` | Seeded admin username (created once on first run) |
| `DEFAULT_ADMIN_PASSWORD` | no | `ChangeMeNow!2026` | Seeded admin initial password (change immediately) |

On first boot with the `users` table absent, `UsersService.onModuleInit` creates the `users` + `user_audit_log` tables and seeds a single default admin from the env vars above. The seed runs **only once**; on subsequent restarts (table already exists) no seeding occurs. The seed event is logged loudly to the console.

In dev, if `JWT_SECRET` is missing, the `AuthModule` auto-generates a 48-byte random secret and persists it to `apps/api/.env` so sessions survive restarts. In production (`NODE_ENV=production`) the app refuses to boot without a `JWT_SECRET` of at least 32 characters — store it in AWS SSM / Secrets Manager.

#### First login

1. Start API + Web (`pnpm dev`).
2. Visit `https://localhost:3000/login` (web dev server uses HTTPS via `--experimental-https`).
3. Sign in with `admin` / `ChangeMeNow!2026` (or whatever `DEFAULT_ADMIN_*` you set in `apps/api/.env`).
4. As admin you land on `/user-management`. **Change the default admin password immediately** by adding a new admin or resetting your own password.
5. From `/user-management` add Volunteers — give them their username + initial password out-of-band (no email reset is configured).

#### Auth model summary

- Passwords are hashed with **argon2id** (never stored or logged in plaintext; never "decrypted").
- Login issues two cookies: `pprcv_token` (httpOnly JWT, 7d) and `pprcv_session` (non-httpOnly, read by Next.js `middleware.ts` only for client-side redirects — not trusted by the API).
- Stateless session revocation via `token_version`: a password reset or deactivation bumps it, invalidating all previously-issued JWTs for that user.
- Login rate limiting: 5 failed attempts within 15 minutes → 30-minute account lockout.
- Two roles: `ADMIN` and `VOLUNTEER`. Volunteers can access `/validate` + `/compare`; Admins additionally access `/user-management`.
- Admin write actions (create user, reset password, activate/deactivate) are recorded in `user_audit_log` with actor + target + timestamp.

### Verify

```bash
# List regions
curl http://localhost:3001/api/regions
# → ["NCR", "CAR", "Region I", ...]

# List contests (national level)
curl http://localhost:3001/api/contests
# → [{"code": "00399000", "name": "SENATOR", ...}, ...]

# Fetch results (national level)
curl "http://localhost:3001/api/results?level=national"
# → { "level": "national", "contests": [...] }

# Geographic cascade
curl http://localhost:3001/api/regions/NCR/provinces
curl http://localhost:3001/api/regions/NCR/provinces/MANILA/municipalities
```

### Tests

```bash
cd apps/api && pnpm test
# → 74 passed (auth, users, guard, plus existing analytics/results/scan/precinct)
```

---

## 4. Frontend (apps/web)

Next.js frontend that displays election results with geographic filtering.

### How it runs

Starts automatically via `pnpm dev` from the project root.

### Configuration

| Env var | Default | Description |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001/api` | API endpoint |

### Verify

Open http://localhost:3000/results in a browser. You should see:

- A geographic selection panel (Region → Province → Municipality → Barangay → Precinct)
- Contest category tabs (All, Senator, Governor, etc.)
- Vote counts per candidate

---

## 5. Run Everything

```bash
# Single command — starts both API (port 3001) + Frontend (port 3000)
pnpm dev
```

This uses Turborepo to run `dev` in both `apps/api` and `apps/web` concurrently.

### Service summary

| Service | Location | Port | Start command |
|---|---|---|---|
| Frontend | `apps/web/` | 3000 | `pnpm dev` (from root) |
| Backend | `apps/api/` | 3001 | `pnpm dev` (from root) |
| ETL | `apps/etl/` | — | `python3 apps/etl/scripts/run_aggregation.py ...` |
| DB | Postgres local | 5432 | `brew services start postgresql@16` |
| Redis | local | 6379 | `brew services start redis` |

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `duckdb: command not found` | DuckDB CLI not installed | `brew install duckdb` (macOS) or download from duckdb.org (Windows) |
| `No files found matching the pattern` | Parquet files missing or wrong path | Run ETL or set `PARQUET_BASE_PATH` |
| `could not connect to server: Connection refused` | Postgres not running | `brew services start postgresql@16` (macOS) or start PostgreSQL service via Windows Services panel |
| `FATAL: role "X" does not exist` | Postgres user mismatch | `createuser -s $(whoami)` or set `PGUSER` in `apps/etl/.env` |
| `database "pprcv_local" does not exist` | Database not created | `createdb pprcv_local` |
| Frontend shows blank page / 404 | API not running | Wait for `pnpm dev` to finish starting both services |
| `Module not found: Can't resolve` | Node deps not installed | `pnpm install` |
| API returns stale results | DuckDB querying old Parquet | Re-run ETL aggregation |
| `ValueError: candidates.csv is required when the results CSV uses CANDIDATE_CODE` | results.csv is in BARMM format but `--candidates` was not passed | Add `--candidates sample-csv/candidates.csv` to `run_aggregation.py` / `run-aggregation-and-seed.sh` |
| Contest names show as raw 8-digit codes | `contest-names.json` not regenerated for the current dataset | `node apps/etl/scripts/generate-contest-names.mjs` |
| `python: command not found` | macOS has no `python` alias by default | Use `python3` instead of `python` |
| `'cp' is not recognized` | Windows uses `copy` instead of `cp` | Use `copy apps\etl\.env.example apps\etl\.env` |
| `'createdb' is not recognized` | PostgreSQL `bin/` not in PATH | Add `C:\Program Files\PostgreSQL\16\bin` to your system PATH |
| `Could not connect to Redis` | Redis not running or wrong REDIS_URL | `brew services start redis`; verify with `redis-cli ping` |
| Analytics return empty data with Redis configured | Redis running but cache not seeded | Run `npx ts-node apps/api/scripts/seed-redis.ts` |
| `psycopg2` import error | Python deps missing | `pip install psycopg2-binary python-dotenv` |
