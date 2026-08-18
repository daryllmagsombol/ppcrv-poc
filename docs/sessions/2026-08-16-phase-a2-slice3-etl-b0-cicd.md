# Session Log — 2026-08-16

**Scope:** Phase A.2 Slice 3 (ETL pipeline) deployment + validation on the PPCRV AWS prod account, and Phase B.0 GitHub Actions build/push automation.
**Branch:** `feature/aws-planning` (PR → `master`, default branch is `master`, branch-protected)
**AWS profile:** `ppcrv-prod` · Account `023894313831` · Region `ap-southeast-1`

---

## Objective

- Deploy Slice 3 (ETL pipeline) infra + task definitions on AWS prod (Fargate, x86_64).
- End-to-end validation: Aurora reference data → ETL aggregation → S3 parquet → Glue/Athena → Redis cache → API read-back via CloudFront.
- Phase B.0: GitHub Actions OIDC-based image build/push for both `prod-api` and `prod-etl` images, with an arch sanity check.
- Fix the final GA workflow failure (false-negative arch check on buildx attestation manifests).

---

## What Was Done

### 1. Slice 3 Infrastructure (Terraform)

- Applied full Slice 3 module set: `Apply complete! Resources: 58 added, 2 changed, 1 destroyed`, zero errors.
- Created live resources:
  - ETL S3 bucket: `ppcrv-etl-023894313831-ap-southeast-1`
  - EFS filesystem: `fs-07d0f72400ce74371`, access point `fsap-0555a6c8106d3a69c`
  - Glue crawler `ppcrv-prod-parquet` (READY), Glue DB `ppcrv`, table `parquet`
  - Lambda trigger `ppcrv-prod-etl-trigger` (VPC-attached, SETNX lock `etl:trigger:lock` 300s TTL, container overrides `RESULTS_KEY`/`PRECINCTS_KEY`/`JOB_ID`)
  - SNS `ppcrv-prod-etl-failures`, SQS DLQ `ppcrv-prod-etl-dlq`
  - ETL SG `sg-06555d3d43dbb5311`, subnets `subnet-0e5cea7b0dfb86be2`, `subnet-0603bd28a63375d48`

### 2. Task Definitions (x86_64)

| Task def | Image | Notes |
|---|---|---|
| `ppcrv-prod-api:8` | `ppcrv/prod-api:98a1d15` | X86_64, DuckDB CLI 1.2.2 baked in, EFS RO mount, `PARQUET_BASE_PATH=/mnt/parquet` |
| `ppcrv-prod-etl` | `ppcrv/prod-etl:a4b587c` | X86_64, `ETL_CLOUD_MODE=1`, `DUCKDB_TEMP_DIR=/tmp/_duckdb_temp`, `DUCKDB_THREADS=4`, EFS RW mount, `PGPASSWORD` from SSM `/ppcrv/prod/pg-password` |
| `ppcrv-prod-load-ref:1` | `ppcrv/prod-etl:a4b587c` | Command: `scripts/load_ref_data.py --from-s3 s3://ppcrv-etl-023894313831-ap-southeast-1/ref/ --fresh` |

### 3. End-to-End Validation (VERIFIED)

- Aurora reference tables populated: 339 / 5,645 / 93,629 / 41,647 rows.
- ETL pipeline run: exit 0 in ~3.5 min on 100K-sample (`ETL_SAMPLE`), aggregator ~32s.
- S3 `parquet/` prefix: 35,576 objects ≈ 46MB.
- Glue/Athena: `COUNT(*) = 326,514` = sum of all 6 levels.
- Redis: 30,673 keys + `results:version=1`.
- API via CloudFront `dw0jiye9e8sr0.cloudfront.net`:
  - `/` → 200
  - `/healthz` → 200
  - `/api/results?level=national` → 200 (3,188 contests)
  - `/api/regions` → 200 (20 regions)
  - `/api/analytics/geography-status` → 200
- API + web ECS services healthy (2/2 and 1/1 running).

### 4. Perf Fix (commit `a4b587c`)

ETL_CLOUD_MODE=1 pipeline (25x speedup over EFS-write):
1. Aggregator writes parquet to `/tmp/parquet_staging` (Fargate SSD).
2. `aws s3 sync` staging → S3 (multi-threaded, 174.9s).
3. Seed Redis from staging (`PARQUET_BASE_PATH` overridden; 14.9s).
4. S3 → EFS backsync last (~200s).

Local dev unaffected (env unset). `awscli` added to ETL Dockerfile.

### 4a. Detailed Changes — Aggregation (`apps/etl/src/etl/aggregator.py`)

**DuckDB temp spill on Fargate SSD (env `DUCKDB_TEMP_DIR`):**
- `temp_directory` previously hardcoded to `<output_dir>/_duckdb_temp`. Now:
  `temp_dir = Path(os.environ.get("DUCKDB_TEMP_DIR", str(output_dir / "_duckdb_temp")))` — local-dev default unchanged (matches USE.md contract), in-cloud task def sets `/tmp/_duckdb_temp`.
- Why: Fargate's ephemeral SSD (/tmp) is ~30x lower latency than EFS for DuckDB spill. Without it, the 24M-row aggregation took >25 min vs the 1m40s local benchmark.

**Thread count (env `DUCKDB_THREADS`):**
- `SET threads=2` was hardcoded (USE.md benchmark was 2). Now `SET threads={int(os.environ.get('DUCKDB_THREADS', '2'))}` — in-cloud task def sets `4` to use the full 4 vCPU Fargate allocates.

**Per-level timing instrumentation (commit with `b6a68b2`):**
- Added `time.monotonic()` timers around each level + its COPY/GROUP BY and stats phases, logged with `flush=True`:
  - `[aggregator] level={level} start (cols={group_cols})`
  - `[aggregator] level={level} COPY+GROUP_BY took {s:.2f}s`
  - `[aggregator] level={level} stats({n} files) took {s:.2f}s rows={r} votes={v}`
  - `[aggregator] level={level} DONE total {s:.2f}s`
- Aggregation logic itself unchanged: fresh DuckDB connection per level (avoids accumulating memory), `memory_limit='6GB'`, `preserve_insertion_order=false`, stream CSV → LEFT JOIN precincts (LPAD 8-digit match) → GROUP BY → COPY to Hive-partitioned Parquet (`PARTITION_BY contest_code`), stats read back from written files.

### 4b. Detailed Changes — Seeding & Orchestration (`apps/etl/scripts/run_etl_job.py`)

**Original flow (local-dev path, still active when `ETL_CLOUD_MODE` unset):**
- `download_inputs`: boto3 download of `results.csv`, `precincts.csv`, `contest-names.json` to `/tmp`.
- `clean_parquet_base`: rm -rf the 6 level dirs under `PARQUET_BASE_PATH` (clean slate each run).
- Aggregation → `sync_parquet_to_s3` (boto3 per-file `upload_file` loop, ~35K files — slow) → `run_seed` (bundled `ts-node /seed/seed-redis.ts`).
- `build_seed_env`: passes through `PGHOST/PGDATABASE/PGUSER/PGPASSWORD` + sets `PARQUET_BASE_PATH`, `CSV_PATH`, `CONTEST_NAMES_PATH`, `REDIS_URL`, `ETL_VERSION` for the seed subprocess.

**Cloud flow (`ETL_CLOUD_MODE=1`, in-cloud task def):**
- `staging_dir = /tmp/parquet_staging` (ephemeral SSD); aggregator writes there instead of EFS (`output_dir=Path(staging_dir)`), staging wiped per run.
- **Phase 1 — `_aws_s3_sync(staging → s3://.../parquet/)`:** replaced the boto3 per-file upload loop with `aws s3 sync --delete --quiet --exclude _duckdb_temp/*` (multi-threaded C++ — ~10x faster for file-heavy Hive-partitioned Parquet). Raises `RuntimeError` on non-zero exit; counts objects via best-effort `aws s3 ls --recursive --summarize` (reads `Total Objects:`).
- **Phase 2 — seed from staging SSD:** `seed_env["PARQUET_BASE_PATH"] = staging_dir` override → seed-redis reads staging instead of EFS (14.9s; doesn't wait for the EFS backsync).
- **Phase 3 — S3 → EFS backsync:** `_aws_s3_sync(s3://.../parquet/ → /mnt/parquet/)` runs LAST to populate the API's read mount; `_collect_parquet_files_live` refreshes `result.output_files` to final EFS paths so the success log reports real EFS paths.
- Success log per level: `{level:>12s}: {votes:>10,d} votes, {rows:>8,d} rows, {n:>3d} files`, plus `s3_objects_synced=`.

**Failure path:** any exception → `FATAL: {exc!r}` → best-effort SNS publish to `ppcrv-prod-etl-failures` (if `SNS_TOPIC_ARN` set) → exit 1.

**Seed script itself (`apps/etl/seed/seed-redis.ts`):** bundled into the ETL image at `/seed/` with its own `package.json` + `tsconfig.json`; invoked via `ts-node` with the env above; writes level-grouped result keys + `results:version` to Redis.

### 5. Validation Bug-Fixes (commit `b6a68b2`)

- aurora → etl SG ingress for 5432.
- Lambda PassRole `iam:PassedToService=ecs.amazonaws.com` condition removed (implicitDeny).
- Lambda `_object_exists` swallows 403 (SSE-KMS in-progress multipart).
- `run_etl_job.py` imports `etl.aggregator` (PYTHONPATH=/app/src), not `src.etl.aggregator`.
- `ETL_SAMPLE` env knob.

### 6. Phase B.0 — CI/CD

- OIDC provider + role `ppcrv-prod-github-actions-push` (live policy verified, ECR push scope for `ppcrv/prod-etl` + `ppcrv/prod-api`).
- Repo secrets (set by user): `AWS_DEPLOY_ROLE_ARN` = `arn:aws:iam::023894313831:role/ppcrv-prod-github-actions-push`, `AWS_ACCOUNT_ID` = `023894313831`.
- Workflows: `.github/workflows/build-and-push-etl.yml` + `build-and-push-api.yml` (canonical `setup-buildx-action@v4` + `build-push-action@v7`, `platforms: linux/amd64`).
- Both images built/pushed via GA on ubuntu-latest (x86 path; local Docker Desktop aarch64 lacks buildx cross-build).

### 7. GA Sanity-Check Hotfix (commits `fcb9d5e` + `0e0420d`)

**Problem:** `build-and-push-api` run on `3c4d7b1` failed at "Confirm image arch is amd64" with exit code 2 — even though the image was valid.

**Root cause (2 bugs in the check):**
1. `docker buildx imagetools inspect --format '{{json .}}'` returns manifests **nested under `manifest`**, not top-level — parser read `d.get('manifests', [])` → empty.
2. Buildkit's default provenance emits an **attestation-manifest** entry (`platform.architecture: "unknown"`) alongside the real amd64 manifest — a strict `len(manifests) != 1` assertion fails on a valid single-arch image.

**Fix (both workflows):** parse `d['manifest']['manifests']`, filter out entries with `architecture in (None, 'unknown')` (attestation metadata), then assert `platform_archs == ['amd64']`.

**Also fixed:** `0e0420d` restored 6-space step indentation in the ETL workflow (broken by `fcb9d5e`, verified via `yaml.safe_load` before push).

---

## Current Live State (end of session)

- **ECR API tags:** `4b0da0a` (old arm64), `98a1d15` (x86, live), `3c4d7b1` (x86, valid, unused).
- **Live API task def:** rev :8, `ppcrv/prod-api:98a1d15`, X86_64/LINUX, 2/2 running, healthz 200.
- **Branch state:** `feature/aws-planning` is 2 commits ahead of `origin/master` (the 2 workflow hotfixes). Master is 2 ahead (prior PR merges `3c4d7b1` + `fade2ef`).
- **Merge safety verified:** `git merge-tree` exit 0, zero conflict markers. Only `.github/workflows/**` files change → no auto-trigger of GA (paths filters exclude workflows), no terraform apply needed, no redeploy, no ECR push.

---

## Key Learnings / Gotchas

- **`terraform.tfvars` is gitignored** and uses padded alignment (`image_tag              = "98a1d15"`) — `sed 's/^image_tag = //'` fails; use the edit tool.
- **GitHub doesn't reliably trigger a workflow added in the same commit** — needed a no-op commit (`98a1d15`) to trigger the first API build.
- **`terraform plan` shows 3 cosmetic drifts** (kms key policy ARN-vs-UUID; OIDC thumbprint empty-vs-populated; IAM jsonencode) — behavioral no-ops.
- **Local Docker cannot cross-build x86** (aarch64, no buildx) — GA ubuntu-latest is the x86 build path.
- **SECURITY RULE:** never read `~/.aws/*`; verify auth only via `aws sts get-caller-identity --profile ppcrv-prod`.
- **Never hardcode credentials** — `PGPASSWORD` lives in SSM Parameter Store (SecureString, KMS-encrypted).

---

## Relevant Files

- `.github/workflows/build-and-push-api.yml` — arch sanity check (fixed)
- `.github/workflows/build-and-push-etl.yml` — arch sanity check (fixed)
- `apps/etl/scripts/run_etl_job.py` — cloud orchestrator (ETL_CLOUD_MODE staging, `_aws_s3_sync`, seed env, backsync, `ETL_SAMPLE`)
- `apps/etl/src/etl/aggregator.py` — `DUCKDB_TEMP_DIR`/`DUCKDB_THREADS` env knobs, per-level timing
- `apps/etl/seed/seed-redis.ts` — bundled Redis seeder (ts-node, env-driven, `results:version`)
- `apps/etl/seed/package.json` + `apps/etl/seed/tsconfig.json` — seed script toolchain
- `apps/api/Dockerfile` — DuckDB CLI 1.2.2 install (amd64 zip)
- `apps/etl/Dockerfile` — multi-runtime py+node, `awscli`, `/seed/seed-redis.ts`, `ENTRYPOINT ["python","scripts/run_etl_job.py"]`
- `infra/terraform/terraform.tfvars` (gitignored) — `image_tag = "98a1d15"`, `etl_image_tag = "a4b587c"`
- `infra/terraform/modules/fargate-api/main.tf` — runtime_platform X86_64, EFS RO, PARQUET_BASE_PATH
- `infra/terraform/modules/fargate-etl/main.tf` — ETL task def, ETL_CLOUD_MODE + DuckDB env, EFS RW
- `infra/terraform/modules/github-oidc-ecr-push/` — OIDC provider + push role
- `docs/runbooks/etl-upload.md` — operator runbook
- `.superpowers/sdd/progress.md` — SDD ledger

---

## Next Steps / Follow-Ups

1. Create PR `feature/aws-planning → master` and merge (verified conflict-free; will not auto-trigger GA or require apply).
2. After merge, the next `apps/api/**` or `apps/etl/**` push to master triggers GA with the corrected sanity check (should pass).
3. Optional: re-run the failed `build-and-push-api` job on `3c4d7b1` to get a green run for the record.
4. Consider adding `provenance: false` to `build-push-action` if attestation entries are unwanted in the index.