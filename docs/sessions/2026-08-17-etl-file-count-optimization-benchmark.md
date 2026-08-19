# Session Log — 2026-08-17 (ETL file-count optimization + atomic EFS swap + benchmark)

**Scope:** Reduce the ~156K Parquet files that dominated the cloud ETL's sync phases (46.5 min run) to ~34K, add a zero-downtime atomic EFS swap, and land a full-run benchmark to confirm the fix.
**Branch:** `feature/aws-planning` · **AWS profile:** `ppcrv-prod` · **Account:** `023894313831` · **Region:** `ap-southeast-1`
**Commit:** `2669797` · **Image:** `ppcrv/prod-etl:2669797` · **Run job_id:** `aa0d8569-332e-430e-a5ae-9ee2b79bc819`

---

## Objective

- Collapse DuckDB's Hive-partitioned Parquet output from ~156,084 tiny files to one file per `contest_code` partition (~33,744) so `aws s3 sync` and Redis seeding stop paying a fixed per-object cost.
- Make the EFS population atomic (no mid-sync partial reads by the API).
- Preserve the Hive layout (`level/contest_code=<int>/data_N.parquet`) and the API's `**/*.parquet` glob + Hive auto-detection — zero API breakage.

---

## What changed

| File | Change |
|---|---|
| `apps/etl/src/etl/aggregator.py` | `ORDER BY contest_code` in the COPY subquery; `SET threads` now reads `DUCKDB_WRITE_THREADS` (default 1); added `SET partitioned_write_max_open_files` (default 100000). |
| `apps/etl/scripts/run_etl_job.py` | Cloud mode syncs S3 → `versions/v<ts>/` on EFS, then atomically flips the `current` symlink (`os.symlink` + `os.replace`) before seed. Added `_migrate_legacy_layout` (self-healing one-time migration of legacy level dirs → `versions/v0` + `current`), `_gc_old_versions` (keep last 2). |
| `infra/terraform/modules/fargate-etl/main.tf` | Env: `DUCKDB_WRITE_THREADS=1`, `DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES=100000` (replaced `DUCKDB_THREADS=2`). |
| `infra/terraform/modules/fargate-api/main.tf` | `PARQUET_BASE_PATH` → `/mnt/parquet/current` (mount stays at `/mnt/parquet`). |
| `docs/DEV-SETUP.md` | DuckDB config table + fixed stale Hive-layout `ls` example. |

### Root cause (why 156K files)

DuckDB's partitioned `COPY` writes **one file per thread per directory**, and `partitioned_write_max_open_files` defaults to `100` — against ~5,645 `contest_code` partitions, the writer rotated through a 100-file window and fragmented each partition (precinct hit ~19 files/partition = 106,989 files). `ROW_GROUP_SIZE` was *not* the driver (per-partition rows ≈ 2,002 ≪ 122,880).

---

## Benchmark — full run (commit `2669797`, 2026-08-17 09:14:29Z → 09:31:58Z)

**Total: ~17.5 min (baseline 46.5 min — 2.7x faster).**

| Phase | Before (a899229) | After (2669797) | Note |
|---|---|---|---|
| Provisioning + download | 51s | ~41s | |
| Aggregate (6 levels) | ~179s | ~177s | unchanged |
| └ national | 12.9s | 20.4s | threads=1 (slightly slower) |
| └ barangay | 24.8s | 39.7s | threads=1 + ORDER BY sort |
| └ precinct | 99.5s | **52.1s** | writes 19x fewer files |
| staging→S3 sync | 801s (13.4m) | 469s (7.8m) | incl. one-time `--delete` of ~122K stale files |
| S3→EFS backsync | 1128s (18.8m) | **202.7s (3.4m)** | 5.6x |
| Seed (Redis) | 369s (6.2m) | **36.6s** | 10x |

**File counts (per level, before → after):** national 8,900→5,624 · region 9,084→5,624 · province 8,800→5,624 · municipality 9,243→5,624 · barangay 13,068→5,624 · precinct **106,989→5,624**. **Total 156,084 → 33,744 (4.6x).**

**Correctness:** `total_votes` = 1,147,001,580 identical across all 6 levels (matches baseline). 5,624 contests. Redis 54,241 keys, `results:version=4`.

**Post-run UX:** `?level=national` → 200, 5,624 contests, cached **1.2s**. `current` symlink + legacy migration worked (no 404).

---

## Future improvements (deferred)

### 1. Cold-cache read latency (highest value, still open)
First query after a `results:version` bump still took **~64s** (national) before landing in Redis. Cause: even at 5,624 files/level, DuckDB-on-EFS pays per-file NFS open cost (`5,624 × ~10ms`). This is the *separate* issue from benchmark §6 (the file-count fix accelerated sync/seed but did **not** fully solve cold reads). Candidate levers (needs a design pass):

- **Coalesce to far fewer files for the API read path.** The API globs `{level}/**/*.parquet` and does its own `GROUP BY` — it does not require Hive partitioning for correctness. Only Glue/Athena needs `contest_code=` partitioning (for pruning). Options: (a) also write one compacted `{level}.parquet` (or per-region) alongside the Hive tree, pointed at by a second `PARQUET_BASE_PATH`; (b) increase DuckDB `ROW_GROUP_SIZE` + `ROW_GROUPS_PER_FILE` for larger files; (c) a single DuckDB DB file per level with row-group pruning.
- **Cache pre-warming:** the API is cache-first, so pre-seeding the results cache for hot geo filters during seed would eliminate most cold misses entirely.
- Re-validate against the ALB/CloudFront timeout (observed 504 on cold `region`/`barangay`/`precinct` in the prior session).

### 2. Move `_migrate_legacy_layout` to the start of cloud mode
Currently migration runs at `_prepare_efs_version_dir` (after aggregation + staging→S3). Between `terraform apply` (API → `/mnt/parquet/current`) and that step, cold-cache reads 404. Moving the migration to the top of `main()` (before `download_inputs`) shrinks the window to ~task-start latency. Cache hits are unaffected either way.

### 3. Workflow cleanup (pending from prior session)
Remove `feature/aws-planning` from `build-and-push-etl.yml` `branches:` so future pushes build **master-only**. Kept as-is during this test cycle per operator request.

### 4. Optional
- Next full run's staging→S3 should be ~2–3 min (no more 122K stale deletes), pushing total toward ~12 min — re-benchmark to confirm.
- Bump ETL task memory (8GB → 12–16GB) if the barangay aggregation grows and `threads=1` + 7GB ever becomes insufficient (threads=1 is lower-memory than the old threads=4, so this is only a future-growth hedge).

---

## Key learnings

- Fargate's `nofile` ulimit is already `65535`/`65535` (not 1024), so `partitioned_write_max_open_files=100000` needs **no** ulimit change — verified against current AWS docs before writing the fix.
- The Lambda `S3_BUCKET`/`ECS_TASK_DEFINITION_ARN` env updates atomically with a full `terraform apply`; the trigger ran the new image (`:11`) immediately after apply.
- Triggering a run without re-uploading 2.2GB CSVs: `aws lambda invoke` with a synthetic `ObjectCreated` payload (both canonical keys already in the bucket), `--cli-binary-format raw-in-base64-out`.

---

## Relevant files

- `apps/etl/src/etl/aggregator.py` — `DUCKDB_WRITE_THREADS`, `DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES`, `ORDER BY contest_code`
- `apps/etl/scripts/run_etl_job.py` — versioned EFS dirs + atomic `current` symlink swap + migration/GC
- `infra/terraform/modules/fargate-etl/main.tf`, `fargate-api/main.tf` — env knobs / `PARQUET_BASE_PATH`
- `docs/DEV-SETUP.md` — DuckDB config table
- `apps/api/src/modules/results/results.service.ts` — `**/*.parquet` glob reader (Hive auto-detect)
