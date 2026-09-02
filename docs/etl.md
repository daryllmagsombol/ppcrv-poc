# apps/etl — Data Aggregation / ETL Pipeline

## System Context

This repository (`sqe-ppcrv-revamp`) is a pnpm + Turborepo monorepo for an election results
verification system: volunteers scan QR codes from vote-counting-machine receipts at precincts,
the scanned tallies are compared against official results, and the public can explore aggregated
results and reporting-rate analytics. It consists of three cooperating apps — `apps/etl` (this
module, a Python/DuckDB pipeline), `apps/api` (a NestJS service), and `apps/web` (a Next.js UI).
`apps/etl` is the upstream data producer: it ingests official results CSVs, aggregates them at six
geographic levels into Hive-partitioned Parquet, loads Postgres reference tables, and seeds the
Redis analytics cache — everything `apps/api` serves to `apps/web` originates here.

## 1. Purpose & Responsibility

- Turn operator-uploaded official **results.csv** (per-contest, per-precinct tallies) and
  **precincts.csv** (geography/registerede-voters master data) into query-ready artifacts.
- Aggregate vote counts at **six levels** — national, region, province, municipality, barangay,
  precinct — partitioned per contest.
- Maintain the Postgres reference tables (`ref_*`) the API needs for geography lookups, candidate
  name resolution, and precinct listings, plus the `parse_history` run log.
- Seed the API's Redis analytics cache and bump the `results:version` key that invalidates the
  API's results cache.

## 2. Tech Stack

Source: `apps/etl/pyproject.toml`, `apps/etl/Dockerfile`, `apps/etl/USE.md`.

| Concern | Choice |
|---|---|
| Language | Python 3.12 (plus one bundled Node/TypeScript seed script) |
| Aggregation engine | **DuckDB SQL** (`duckdb>=1.0`) — pure SQL over `read_csv_auto`; **pandas is not a dependency** |
| Parquet I/O | pyarrow (validation in tests); output written by DuckDB `COPY ... TO (FORMAT PARQUET, PARTITION_BY contest_code)` |
| Cloud | boto3 + awscli (S3 sync, Lambda trigger), Fargate (see §5) |
| Postgres | psycopg2-binary |
| Redis | `redis>=5.0` (Python client in Lambda; TS seeding via bundled `apps/api/scripts/seed-redis.ts` run with ts-node) |
| Packaging | Non-installed "app dir" style: `PYTHONPATH=/app/src` in Docker, `pythonpath=["src"]` in pytest; entry scripts run directly |
| Tests | pytest ≥8 |

## 3. Data Sources & Destinations

### Inputs

**Local development** (repo-root sample datasets):

| Directory | Files | Notes |
|---|---|---|
| `sample-csv/` | `results.csv`, `precincts.csv`, `candidates.csv`, `contest.csv`, `parties.csv` | national dataset (`CANDIDATE_NAME` format) |
| `sample-csv-barmm/` | same 5 files | BARMM dataset (`CANDIDATE_CODE` format) |

The two CSV formats are auto-detected by header sniffing —
`apps/etl/src/etl/schema.py:7-22` `detect_candidate_column()` returns `"candidate_code"` or
`"candidate_name"`.

**Cloud** (S3 ETL bucket; prefixes documented in
`infra/terraform/modules/etl-storage/main.tf:15-21`):
- `uploads/results.csv`, `uploads/precincts.csv` — aggregate inputs, uploaded from the web ETL
  dashboard; uploads no longer auto-trigger anything (see §5)
- `ref/contest.csv`, `ref/candidates.csv` — reference data. `ref/contest.csv` (env
  `CONTEST_CSV_KEY`, default `ref/contest.csv`) replaces the old `ref/contest-names.json` — the
  orchestrator downloads it and regenerates `/tmp/contest-names.json` itself
- Downloaded to `/tmp/` by `scripts/run_etl_job.py` `download_inputs()`.

### Core transform

`apps/etl/src/etl/aggregator.py:59-106` `_join_query()` — DuckDB SQL: results CSV LEFT JOIN
precincts CSV **on `LPAD(r.precinct_code,8,'0') = LPAD(p.clustered_prec,8,'0')`** (line 104);
BARMM format additionally LEFT JOINs candidates on padded contest+candidate codes (lines 79-83).

### Outputs

1. **Hive-partitioned Parquet** (primary output) — 6 trees, `PARTITION_BY contest_code`
   (`aggregator.py:168-179`):
   `output/{national,region,province,municipality,barangay,precinct}/contest_code=NNNNNNNN/data_0.parquet`.
   Locally under `apps/etl/output/` (a small sample tree is committed to the repo). In cloud:
   written to Fargate SSD `/tmp/parquet_staging` → synced to `s3://<bucket>/parquet/` → synced to
   EFS `/mnt/parquet/versions/vN/` with an **atomic `current` symlink flip**
   (`run_etl_job.py:359-397`, `204-217`).
2. **Postgres ref tables** — `ref_parties`, `ref_contests`, `ref_precincts` (acm_id, reg_name,
   prv_name, mun_name, brgy_name, pollplace, clustered_prec, registered_voters), `ref_candidates`
   (with `position` from results.csv `TOTALIZATION_ORDER`) — `scripts/load_ref_data.py:44-75,109-152`.
3. **Redis** — analytics keys + `results:version` bump, written by the bundled
   `apps/api/scripts/seed-redis.ts` (`run_etl_job.py:157-159`; `seed-redis.ts:459-461`).
4. **`parse_history`** Postgres table — filename, sha256, row count, etl_version
   (`seed-redis.ts:393-427`), which the API surfaces as `/api/last-updated`. A new row
   (fresh `parsed_at`) is inserted on every successful seed, even for an identical CSV.
5. **Pub/Sub notify** — last, after the `parse_history` insert, the seed script
   `PUBLISH results:changed <version>` on Redis pub/sub (`seed-redis.ts`), which the API's
   SSE endpoint forwards to connected browsers. Publishing last guarantees push-triggered
   `/api/last-updated` fetches already see the new run's timestamp.

## 4. Pipeline / Job Structure

### Library modules (`apps/etl/src/etl/`)

| File | Role |
|---|---|
| `schema.py` | Header sniff: legacy `CANDIDATE_NAME` vs BARMM `CANDIDATE_CODE` format |
| `aggregator.py` | **Main engine.** `aggregate_all_levels()` (line 109) — fresh DuckDB connection per level; `LEVEL_CONFIG` (lines 19-56) defines the 6 grouping levels; `COPY (... GROUP BY ...) TO <dir> (FORMAT PARQUET, PARTITION_BY contest_code)`; then stats from written files. Tunable via `DUCKDB_TEMP_DIR`, `DUCKDB_MEMORY_LIMIT` (default 6GB), `DUCKDB_WRITE_THREADS`, `DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES` (lines 128-163) |
| `processor.py` | Legacy single-level `parse_and_aggregate()` (line 16) — older path, kept with its own tests; cloud does **not** use it |
| `models.py` | Dataclasses `AggregationResult`, `LevelResult`, `MultiLevelAggregationResult` |

### Entry points (`apps/etl/scripts/`)

| Command | File | What it does |
|---|---|---|
| `python3 scripts/run_aggregation.py <results.csv> <precincts.csv> <out/> [--candidates ...] [--sample N] [--refresh]` | `run_aggregation.py:20-64` | Local 6-level CSV→Parquet aggregation |
| `python scripts/run_etl_job.py` (**Docker ENTRYPOINT**; env-only config) | `run_etl_job.py:307-428` `main()` | Cloud orchestrator: S3 download → aggregate → S3 sync (`aws s3 sync` subprocess, lines 162-201) → EFS versioned publish + atomic `current` flip (204-252) → seed-redis (157-159) → best-effort version GC (255-293); SNS publish on failure (296-304) |
| `python3 scripts/load_ref_data.py [--fresh] [--from-s3 s3://bucket/ref/]` | `load_ref_data.py:229-289` | Load 4 Postgres ref tables; skip-if-loaded via `already_loaded()` (217-226) |
| `node scripts/generate-contest-names.mjs` | `generate-contest-names.mjs:7-9` | `sample-csv/contest.csv` → `data/contest-names.json` |
| `ts-node /seed/seed-redis.ts` | bundled copy of `apps/api/scripts/seed-redis.ts` | Redis analytics seeding + `results:version` bump + `parse_history` insert |
| `lambda/index.py` `handler` (line 234) | Lambda | Manual `{job_type}` → ECS **trigger** (see §5); S3-event path retained as dormant fallback |

**Cloud ordering:** `download_inputs → aggregate_all_levels → staging→S3 sync → S3→EFS into new
version → atomic `current` symlink → seed-redis (LAST; bumps `results:version`) → GC`
(`run_etl_job.py:359-419`). Ref-load runs as a separate one-shot task.

### AWS Lambda trigger (`apps/etl/lambda/`)

`lambda/index.py` is a real Lambda handler with **two invocation modes**:

**Manual (primary)** — invoked by the API's `POST /api/etl/run` with event
`{"job_type": "aggregate" | "ref_load"}` (`index.py:234-238`):

1. `aggregate` → `ecs.run_task()` on the Fargate ETL task (`ECS_TASK_DEFINITION_ARN`) with
   container overrides `RESULTS_KEY=uploads/results.csv` / `PRECINCTS_KEY=uploads/precincts.csv` /
   `JOB_ID` (`index.py:136-151`); `ref_load` → the load-ref task (`ECS_REF_TASK_DEFINITION_ARN`,
   container `load-ref`).
2. Per-type Redis dedup lock `etl:trigger:lock:<job_type>`, TTL 300s (`index.py:31,90-92`);
   Redis unavailable → proceeds WITHOUT lock.
3. Audits via `LPUSH etl:jobs` (`job_id`, `job_type`, `status=RUNNING`, `task_arn`,
   `triggered_at`, `index.py:203-215`); best-effort SNS failure publish.

**S3 event (dormant fallback)** — the `s3:ObjectCreated` fan-out path is retained in code
(both-files-present `head_object` gate, shared `etl:trigger:lock` dedup, `RunTask` with
`RESULTS_KEY`/`PRECINCTS_KEY`/`JOB_ID`), but the S3 bucket notification that used to fire it was
removed from Terraform, so nothing invokes it anymore (§5).

The ETL task itself is idempotent (re-run rewrites the same Parquet + re-seeds Redis), so a
duplicate is a wasted-cost no-op, not a correctness bug.

## 5. Scheduling / Triggering

**Runs are manual, not cron** — an operator triggers them from the web ETL dashboard
(`/etl-dashboard`) → API `POST /api/etl/run` → Lambda (`{"job_type": ...}`) → ECS `RunTask` (§4).
Terraform evidence in `infra/terraform/`:

- `etl-trigger/main.tf` — Python 3.12 Lambda (VPC-attached) mapping `job_type` → `RunTask`; its
  former `aws_s3_bucket_notification` (`s3:ObjectCreated:*` under `uploads/*.csv`) and S3 invoke
  permission were **removed** — operator uploads no longer trigger anything automatically.
- `fargate-etl/main.tf:210-315` — ECS task definition, **RunTask on-demand, explicitly no ECS
  service** (comment line 210). 4 vCPU / 8 GB; EFS `parquet` volume at `/mnt/parquet`;
  `ETL_CLOUD_MODE=1` and `DUCKDB_*` knobs as env; `PGPASSWORD` from SSM;
  `CONTEST_CSV_KEY=ref/contest.csv` pinned. `RESULTS_KEY`/`PRECINCTS_KEY`/`JOB_ID` are
  deliberately not pinned — injected per run by the Lambda.
- `etl-messaging/main.tf` — SNS topic `*-etl-failures` + SQS DLQ + CloudWatch DLQ-depth alarm.
- `load-ref-task/main.tf:161-213` — one-shot Fargate task reusing the ETL image with
  `command=["scripts/load_ref_data.py","--from-s3","s3://...","--fresh"]`, triggered via
  `job_type: "ref_load"`.
- No EventBridge rules or cron schedules exist anywhere for the ETL — all cloud runs are manual
  (dashboard → API → Lambda → `RunTask`); local (non-cloud) runs are likewise manual only.

## 6. How Output Is Consumed by `apps/api` (and `apps/web`)

The ETL has **no runtime code dependency** on the API and vice versa — the contract is data:

1. **Parquet via DuckDB CLI** — the API sets
   `PARQUET_BASE_PATH = process.env.PARQUET_BASE_PATH || <repo>/apps/etl/output`
   (`apps/api/src/modules/results/results.service.ts:60-64`) and queries with
   `execFile('duckdb', ['-json', '-c', sql])` (line 81). Same pattern in `analytics.service.ts:73-74`
   and `scan.service.ts:576-582`. In cloud, Terraform points the API at the EFS `current` symlink
   (`PARQUET_BASE_PATH=/mnt/parquet/current`, mounted read-only —
   `infra/terraform/modules/fargate-api/main.tf:235-237,271-273`), i.e. exactly the symlink the
   ETL atomically flips.
2. **Redis cache** — the API's `AnalyticsService` reads the `analytics:geo:*` and vote-share keys
   the seed script writes; the API's results cache is keyed on `results:version`, which **only**
   the ETL's seed script increments (`seed-redis.ts:460`), so each successful run invalidates the
   API's cached results.
3. **Postgres** — the API reads `ref_precincts` (`scan/scan.service.ts:145,327`;
   `precinct/precinct.service.ts:29`), `ref_candidates` (`scan.service.ts:651`), and
   `parse_history` (`parse-history.service.ts`) — all created/loaded by ETL scripts.
4. `apps/web` never touches the ETL directly; it sees the data only through API responses (e.g.
   `/api/last-updated` reflects `parse_history`).

Details of the API side: [docs/api.md](api.md) §5.

## 7. Local Dev Setup & Manual Runs

### Install (`USE.md:5-8`)

```bash
pip install duckdb pytest pyarrow psycopg2-binary   # or:
pip install -e ".[dev]"
```

(pip only — no uv/poetry. `pyproject.toml` has only optional `[dev]` dependencies.)

### Environment variables

Local aggregation needs **no env vars**. Postgres/Redis-dependent steps:

| Var | Where | Default |
|---|---|---|
| `PGHOST`, `PGDATABASE`, `PGUSER` (and `PGPASSWORD`) | `scripts/load_ref_data.py:38-42`, `seed-redis.ts:21-24` | `localhost`, `pprcv_local`, `$USER` |
| `REDIS_URL` | `seed-redis.ts:21-24` (required) | — |
| `S3_BUCKET`, `RESULTS_KEY`, `PRECINCTS_KEY` | `run_etl_job.py:46-68` (required for cloud job; exits 2 if missing) | — |
| `CONTEST_CSV_KEY`, `CANDIDATES_KEY`, `PARQUET_BASE_PATH`, `ETL_VERSION`, `SNS_TOPIC_ARN`, `JOB_ID`, `ETL_SAMPLE`, `ETL_CLOUD_MODE`, `AWS_DEFAULT_REGION` | `run_etl_job.py` (optional) | see script |
| `DUCKDB_TEMP_DIR`, `DUCKDB_MEMORY_LIMIT`, `DUCKDB_WRITE_THREADS`, `DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES` | `aggregator.py:128-163` | 6GB / 1 |
| `CSV_PATH`, `CONTEST_NAMES_PATH` | `seed-redis.ts` (optional) | — |

### Run a job manually

```bash
cd apps/etl

# 6-level aggregation from the committed sample data
python3 scripts/run_aggregation.py sample-csv/results.csv sample-csv/precincts.csv output/
python3 scripts/run_aggregation.py sample-csv/results.csv sample-csv/precincts.csv output/ --sample 100000

# Load Postgres reference tables
python3 scripts/load_ref_data.py [--fresh]

# Seed Redis + parse_history (the same script the cloud job runs as its last phase)
npx ts-node ../api/scripts/seed-redis.ts     # needs REDIS_URL

# Clean regeneration
rm -rf output/
```

The API will pick up `apps/etl/output/` automatically (its default `PARQUET_BASE_PATH`), see
[api.md](api.md) §8. Tests: `pytest tests/ -v` (mock-only suites stub boto3/redis via
`sys.modules`; DuckDB suites run against fixture CSVs in `tests/fixtures/`).

## 8. Data Validation / Error Handling

- **Input validation is header-sniffing only** (`schema.py:17-21`) — format detection, no
  row-level validation. Hard `ValueError` if a BARMM-format CSV lacks a `candidates_path`
  (`aggregator.py:69-74`). DuckDB `read_csv_auto` + SQL casts handle typing (`aggregator.py:90-96`).
- **Graceful empty input**: header-only CSV → zero-count result, no output
  (`processor.py:81-83`); stats COALESCEd to 0 (`aggregator.py:192-198`).
- **Join robustness**: LEFT JOINs so unmatched precincts/candidates don't drop rows;
  `COALESCE(c.candidate_name, r.candidate_code)` fallback (`aggregator.py:76-78`).
- **Fail-fast config**: missing cloud env vars → exit 2 (`run_etl_job.py:46-51`).
- **No retries** — idempotency by design instead: re-runs rewrite the same Parquet and re-seed
  Redis (`lambda/index.py:7-8`); parquet staging base cleaned per run (`run_etl_job.py:83-90`).
- **Consistency**: atomic `current` symlink flip via `os.replace` so the API "never observes a
  partially-synced tree" (`run_etl_job.py:204-217`); `results:version` bumped only after EFS is
  fully populated (comment lines 322-338).
- **Failure notification**: SNS publish on any uncaught exception in both the orchestrator
  (`run_etl_job.py:296-304,424-428`) and the Lambda (`index.py:126-137`) → SQS DLQ (Terraform).
  Redis-lock failures degrade gracefully ("proceeding WITHOUT lock", `index.py:175-178`).
- **Phase reporting**: the orchestrator writes run progress to the Redis hash `etl:job:<JOB_ID>`
  (fields `phase`, `detail`, `updated_at`, `history` JSON array; phases
  `download → aggregate → sync_s3 → publish_efs → seed_redis → done|failed`,
  `run_etl_job.py:103-140`) — the API's `GET /api/etl/status` serves it to the dashboard's phase
  stepper.
- **Failed-run bookkeeping**: on failure the orchestrator best-effort inserts a `parse_history`
  row with `status='FAILED'` (`run_etl_job.py:143-167`) so the dashboard history shows the
  failure, in addition to the SNS publish above.
- **Logging**: plain `print(..., flush=True)` with `[aggregator]`/timing prefixes
  (`aggregator.py:137,183`); `logging` in `lambda/index.py:22-23`.

## Related Modules

- **[apps/api](api.md)** — the sole downstream consumer. Contract: (a) Hive-partitioned Parquet at
  `{PARQUET_BASE_PATH}/{level}/contest_code=…/` read via the DuckDB CLI; (b) Postgres tables
  `ref_parties`, `ref_contests`, `ref_precincts`, `ref_candidates` (created by
  `scripts/load_ref_data.py`) and `parse_history` (written by the seed script); (c) Redis keys
  `analytics:geo:*`, vote-share keys, and `results:version` (cache invalidation) written by
  `apps/api/scripts/seed-redis.ts`, which the ETL executes as its final phase.
- **[apps/web](web.md)** — no direct interaction. The web UI consumes ETL output only through
  API endpoints (`/api/results`, `/api/analytics/*`, `/api/last-updated`, ref-table-backed
  `/api/precincts` and geography drill-downs). The committed `apps/etl/output/` sample tree is
  what a locally-run `apps/api` serves by default.
