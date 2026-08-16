# Session Log — 2026-08-16 (ETL full-run OOM fix + empty-EFS window fix + benchmark)

**Scope:** Root-cause + fix of the UI breakage reading cloud ETL Parquet, fix of the ETL full-run OOM, and the first successful full (24M-row) ETL run — with a phase-level benchmark for future performance tuning.
**Branch:** `feature/aws-planning` · **AWS profile:** `ppcrv-prod` · **Account:** `023894313831` · **Region:** `ap-southeast-1`

---

## Objective

- Diagnose why the UI broke on cloud-generated API data (vs. locally-generated Parquet that worked).
- Fix the full-run DuckDB OOM at the `barangay` aggregation level.
- Fix the empty-EFS window that 400'd the API during ETL re-runs.
- Land one full ETL run and record a phase-level benchmark.

---

## 1. Problem

1. UI broke reading cloud API data. Hypothesis was the `ETL_CLOUD_MODE=1` staging/sync or DuckDB Hive partitioning altered output.
2. Investigation showed the Parquet structure/schema were **byte-identical** cloud vs local — the real difference was that S3 held a **100K-row sample** (`ETL_SAMPLE=100000` validation artifact: 35,576 objects ≈ 46MB), not the full dataset.
3. Launching the full run exposed a second bug: **OOM at the `barangay` level**, which left the system in a degraded state (EFS cleared, never repopulated).

---

## 2. Root causes

### 2a. Cloud Parquet was a sample (not corrupted)
Comparative analysis (cloud vs `apps/etl/output`) found:
- Directory/Hive layout: **identical** (`level/contest_code=<int>/data_N.parquet`).
- Physical schema all 6 levels: **identical** (no `contest_code` column in-file; it is a Hive partition key in both).
- 0 non-standard S3 keys (no `_duckdb_temp`, no `_SUCCESS`).
- Cloud = ~3,188 contests/level, 35,576 objects; local = 5,624 contests/level. Cloud matched the session's `ETL_SAMPLE=100000` validation numbers exactly.
- Both readable by the API's pinned DuckDB CLI v1.2.2 (tested); cloud written by v1.5.5, local v1.5.4.

### 2b. Full-run OOM (DuckDB)
`aggregator.py` hardcoded `SET memory_limit='6GB'` and the task def set `DUCKDB_THREADS=4`. The `barangay` GROUP BY (7 columns, ~10.7M rows) exceeded 6GB at 4 threads:
```
FATAL: OutOfMemoryException("failed to pin block of size 256.0 KiB (5.5 GiB/5.5 GiB used)")
```
The local full run that had succeeded used `DUCKDB_THREADS=2` (default) — the cloud `threads=4` + 6GB combo was never exercised against full data.

### 2c. Empty-EFS window (UX regression from ETL_CLOUD_MODE)
Original cloud flow: `clean_parquet_base` (rmtree EFS) at start → aggregate → S3 sync → seed (bumps `results:version`) → EFS backsync **last**. Because the API's results cache is version-keyed (`results-cache.service.ts`), the version bump invalidated the cache while EFS was still empty → mass 400s. Also, the 4-min EFS rmtree emptied EFS at the very start.

---

## 3. Fixes implemented

| File | Change |
|---|---|
| `apps/etl/src/etl/aggregator.py` | `memory_limit` env-driven via `DUCKDB_MEMORY_LIMIT` (default `6GB`) |
| `apps/etl/scripts/run_etl_job.py` | Cloud mode: skip `clean_parquet_base`; reorder to `staging→S3` → `S3→EFS` → `seed` last |
| `infra/terraform/modules/fargate-etl/main.tf` | `DUCKDB_THREADS` 4→2, add `DUCKDB_MEMORY_LIMIT=7GB` |
| `apps/etl/tests/*` | + tests for memory-limit override and cloud-mode reorder (41 passed) |

New cloud-mode order:
1. `aggregate_all_levels` → `/tmp/parquet_staging` (SSD)
2. `aws s3 sync` staging → S3 (`--delete`)
3. `aws s3 sync` S3 → EFS (`--delete`) — EFS populated **before** seed
4. `seed-redis` last (reads staging SSD; bumps `results:version` only after EFS is full → atomic cache switch)

---

## 4. Deployment

- Commit `a899229` (`a8992296e0377f6d9942a4eabad9879871aa5f7f`) pushed to `feature/aws-planning` → GA `build-and-push-etl.yml` built/pushed `ppcrv/prod-etl:a899229`.
- `infra/terraform/terraform.tfvars`: `etl_image_tag = "a899229"`.
- `terraform apply`: **3 added, 4 changed, 3 destroyed** → ETL task def `ppcrv-prod-etl:10`, load-ref `:10`, Lambda `ECS_TASK_DEFINITION_ARN` → `:10`.

---

## 5. Benchmark — full run (commit `a899229`)

**Baseline (failed run, before fix):** clean_parquet_base 4m12s; aggregate national 13.7s / region 13.9s / province 14.2s / municipality 15.3s; barangay **OOM ~13s in**; total to failure ~6m45s.

**Successful full run (2026-08-16 08:31:47Z → 09:18:18Z, total ~46.5 min):**

| Phase | Duration | Detail |
|---|---|---|
| Provisioning | 44s | Lambda invoke → task RUNNING |
| Download | 7s | 2.2GB results.csv + precincts.csv + contest-names.json |
| Aggregate (6 levels) | **~3 min (179s)** | clean_parquet_base **skipped** |
| └ national | 12.9s | 8,900 files · 41,396 rows |
| └ region | 13.1s | 9,084 files · 45,595 rows |
| └ province | 13.2s | 8,800 files · 61,542 rows |
| └ municipality | ~14s | 9,243 files · 438,913 rows |
| └ barangay | 24.8s | 13,068 files · **10,749,628 rows** |
| └ precinct | 99.5s | 106,989 files · **11,303,820 rows** |
| staging→S3 sync | 801s (13.4 min) | 156,084 objects |
| S3→EFS backsync | 1,128s (18.8 min) | 156,084 objects |
| Seed (Redis) | 369s (6.2 min) | 54,245 keys · 5,645 contests |
| Parse-history + output_files refresh | ~2.8 min | SHA-256 of 2.2GB CSV + EFS `rglob` |

**Data volumes:** total votes **1,147,001,580** (identical across all 6 levels) · 24,054,233 input rows · 5,645 contests · 156,084 Parquet objects.

**Observations:**
- `threads=2` was **not** slower than 4 for aggregate (11–13s/level) — the bottleneck is CSV read + JOIN, not hash parallelism; barangay 22.6s vs OOM at 4 threads.
- `threads=2` also produced **fewer** Parquet files than 4 (national 8,900 vs 13,497) — a side-benefit for sync time.
- Skipping `clean_parquet_base` removed ~4 min from the run.
- The ~2.8 min between seed and SUCCESS is `_collect_parquet_files_live` doing an EFS `rglob` over 156K files (log-only cost).

---

## 6. Post-run UX verification

- `?level=national` → **200**, 5,624 contests (full data). ✓
- `?level=barangay` / `?level=precinct` → **no longer 400** (the original breakage is fixed). ✓

**Remaining performance issue (deferred — revisit after UI testing):**
- On cache **miss**, DuckDB scans ~156K files from EFS and takes >60s → ALB/CloudFront returns **504** (observed on `region`, `barangay`, `precinct`). Once the result lands in the Redis results cache, the same query is ~1s.
- This is the "API reads many tiny Parquet files from EFS via DuckDB" latency, exposed now that full data is loaded. High-value lever for the next tuning pass: reduce file count (larger row-groups / fewer files per partition) so DuckDB-on-EFS scans are fast.

---

## 7. Key learnings / gotchas

- `aws logs tail` **follows by default** — use a short `--since` window + `head`/`grep`, or it blocks until the bash timeout.
- `aws lambda invoke` needs `--cli-binary-format raw-in-base64-out` or a JSON payload is misread as base64.
- ECS `containerOverrides.command` cannot override the image `ENTRYPOINT` (relevant if a one-off EFS-sync task is ever needed).
- The Lambda pins `ECS_TASK_DEFINITION_ARN` to a **specific revision** (`:N`), so a task-def replacement requires a full `terraform apply` (not `-target`) to update the Lambda + its `ecs:RunTask` IAM policy resource ARN.
- Full `terraform plan` shows 3 pre-existing cosmetic drifts (KMS key-id UUID↔ARN, OIDC thumbprint empty↔populated, IAM jsonencode) — behavioral no-ops, but apply reconciles them.
- The GA `build-and-push-etl.yml` triggers on `feature/aws-planning` **and** `master` — the user wants future builds **master-only** (cleanup still pending).

---

## 8. Relevant files

- `apps/etl/src/etl/aggregator.py` — env-driven `DUCKDB_MEMORY_LIMIT`
- `apps/etl/scripts/run_etl_job.py` — cloud-mode reorder + clean-skip
- `infra/terraform/modules/fargate-etl/main.tf` — `DUCKDB_THREADS=2`, `DUCKDB_MEMORY_LIMIT=7GB`
- `apps/etl/tests/test_aggregator.py`, `apps/etl/tests/test_run_etl_job.py` — new tests
- `apps/api/src/modules/results/results-cache.service.ts` — version-keyed results cache (why the bump must be last)
- `apps/etl/scripts/seed-redis.ts` — bumps `results:version` (order-sensitive)
- `.github/workflows/build-and-push-etl.yml` — ECR build trigger

---

## 9. Next steps

1. **UI testing** for behavior inconsistencies (before any further tuning).
2. **Performance tuning** (revisit after UI sign-off): reduce ~156K Parquet files (DuckDB row-group / per-partition file sizing), so cold DuckDB-on-EFS queries drop below the ALB timeout and stop 504ing.
3. **Workflow cleanup** (pending): remove `feature/aws-planning` from `build-and-push-etl.yml` `branches:` so future pushes build only on `master`.
4. Optional: bump ETL task memory (8GB → 12–16GB) if the barangay aggregation grows and `threads=2`+7GB is ever insufficient again.
