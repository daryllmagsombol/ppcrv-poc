# Runbook — Fresh Ref-Data Load into Aurora + Full ETL Refresh

> The operator procedure for **"the codebase changed and the cloud DB/data must be refreshed"**:
> (1) reload the Postgres/Aurora reference tables (`ref_parties`, `ref_contests`, `ref_precincts`,
> `ref_candidates`) from the latest CSVs via the one-shot `ppcrv-prod-load-ref` Fargate task, then
> (2) run a **full clean-slate ETL job** (`ppcrv-prod-etl`) that re-aggregates all six levels,
> republishes Parquet (EFS + S3), reseeds Redis analytics caches, bumps `results:version`, and
> records a `parse_history` row.
>
> This runbook was validated end-to-end on 2026-08-26 (image `128329c`, PR #71 BARMM-QR merge).
>
> **Supersedes** `docs/runbooks/etl-upload.md` §7: the ref-data upload set is now **5 CSVs**
> (adds `results.csv`) plus `contest-names.json`. See [Gotcha G1](#g1) for why the 5th file matters.

**Audience:** operator with the `ppcrv-prod` AWS profile + repo checkout.
**Region:** `ap-southeast-1`. **Account:** `023894313831`.
**Cluster:** `ppcrv-prod`. **Task families:** `ppcrv-prod-load-ref` (ref DB load),
`ppcrv-prod-etl` (aggregation pipeline).

---

## Table of contents

1. [What each step does](#1-what-each-step-does)
2. [Preconditions & auth](#2-preconditions--auth)
3. [Resolve live values](#3-resolve-live-values)
4. [Pre-flight checklist (run ALL of these)](#4-pre-flight-checklist-run-all-of-these)
5. [Step 1 — Upload ref CSVs to s3://…/ref/ (5 files)](#step-1--upload-ref-csvs-to-s3ref-5-files)
6. [Step 2 — Run the load-ref task (--fresh)](#step-2--run-the-load-ref-task---fresh)
7. [Step 3 — Full ETL refresh run](#step-3--full-etl-refresh-run)
8. [Verify success](#8-verify-success)
9. [Troubleshooting / gotchas](#9-troubleshooting--gotchas)
10. [Safety, impact & rollback](#10-safety-impact--rollback)

---

## 1. What each step does

```
sample-csv/*.csv ──s3 cp──► s3://<etl-bucket>/ref/          (STEP 1 — inputs for the DB loader)
                                │
                                ▼
        ECS Fargate one-shot: ppcrv-prod-load-ref               (STEP 2)
        runs: python scripts/load_ref_data.py
              --from-s3 s3://<bucket>/ref/ --fresh
        ├─ downloads 5 CSVs from ref/
        ├─ DROP TABLE ref_candidates/ref_precincts/ref_contests/ref_parties CASCADE
        ├─ CREATE TABLE … (DDL in apps/etl/scripts/load_ref_data.py:44-76)
        └─ COPY each CSV → commit per table

sample-csv/results.csv+precincts.csv ──(already in)──► s3://<bucket>/uploads/
                                │
                                ▼
        ECS Fargate one-shot: ppcrv-prod-etl                    (STEP 3)
        runs: python scripts/run_etl_job.py   (clean-slate EVERY run = local "--refresh")
        ├─ download uploads/results.csv + uploads/precincts.csv + ref/contest-names.json
        │        (+ ref/candidates.csv when results are BARMM CANDIDATE_CODE format)
        ├─ aggregate_all_levels() → national…precinct Parquet (/tmp staging → EFS versioned dir)
        ├─ atomic symlink swap versions/v<epoch>/ ← current
        ├─ sync → s3://<bucket>/parquet/ (Athena-readable)
        ├─ ts-node seed-redis.ts → analytics:* keys, parse_history row
        └─ INCR results:version  (LAST — invalidates API caches only after data is live)
```

Order matters: **load ref data BEFORE the ETL run** when candidate/precinct master data changed,
so `ref_candidates.position` (from `results.csv TOTALIZATION_ORDER`) matches what the aggregation
and the QR-scan validation paths expect.

## 2. Preconditions & auth

```bash
# SECURITY: never read ~/.aws/credentials or ~/.aws/config. Verify identity only via STS:
aws sts get-caller-identity --profile ppcrv-prod
# expect Account: 023894313831
```

- Working repo checkout at the commit you want deployed (**master** after merges).
- Local ref inputs present at `sample-csv/`: `parties.csv`, `contest.csv`, `precincts.csv`,
  `candidates.csv`, `results.csv` (+ repo-root `data/contest-names.json`; regenerate with
  `node scripts/generate-contest-names.mjs` from `apps/etl/` if `contest.csv` changed).

## 3. Resolve live values

```bash
cd infra/terraform && terraform init   # once per machine
ETL_BUCKET=$(terraform output -raw etl_bucket_name)
CLUSTER=$(terraform output -raw ecs_cluster_name)
ETL_SG=$(terraform output -raw etl_sg_id)
SUBNETS_CSV=$(terraform output -raw private_subnet_ids_csv)   # CSV string, NOT the tuple output
LOADREF_TD=$(terraform output -raw load_ref_task_definition_arn)
ETL_TD=$(terraform output -raw etl_task_definition_arn)
echo "bucket=$ETL_BUCKET cluster=$CLUSTER sg=$ETL_SG subnets=$SUBNETS_CSV"
```

Reference values observed 2026-08-26 (use only as sanity check, always prefer the outputs):

| Item | Value |
|---|---|
| ETL bucket | `ppcrv-etl-023894313831-ap-southeast-1` |
| Private subnets | `subnet-0e5cea7b0dfb86be2`, `subnet-0603bd28a63375d48` |
| ETL security group | `sg-06555d3d43dbb5311` (`ppcrv-prod-etl`) |
| Image tag source | SSM `/ppcrv/prod/etl-image-tag` |
| Log groups | `/ecs/ppcrv-prod-load-ref`, `/ecs/ppcrv-prod-etl` |

## 4. Pre-flight checklist (run ALL of these)

These four checks catch every failure mode seen in practice before any prod mutation:

### 4a. Auth
```bash
aws sts get-caller-identity --profile ppcrv-prod --query Account --output text   # → 023894313831
```

### 4b. Image freshness — the running tasks must contain your code changes
```bash
git rev-parse --short HEAD                       # e.g. 128329c
aws ssm get-parameter --name /ppcrv/prod/etl-image-tag \
  --region ap-southeast-1 --profile ppcrv-prod --query Parameter.Value --output text
aws ecr describe-images --repository-name ppcrv/prod-etl --region ap-southeast-1 --profile ppcrv-prod \
  --query 'sort_by(imageDetails,&imagePushedAt)[-1].[join(`,`,imageTags),imagePushedAt]' --output text
```
All three must agree (HEAD SHA == SSM tag == newest pushed ECR tag). If not, STOP — see
[Troubleshooting T1](#t1-stale-image-git-head--ssm-etl-image-tag--newest-ecr-tag) first.
Also confirm the latest task-def revisions pin that tag:

```bash
aws ecs describe-task-definition --task-definition ppcrv-prod-load-ref \
  --region ap-southeast-1 --profile ppcrv-prod \
  --query 'taskDefinition.containerDefinitions[0].image' --output text
aws ecs describe-task-definition --task-definition ppcrv-prod-etl \
  --region ap-southeast-1 --profile ppcrv-prod \
  --query 'taskDefinition.containerDefinitions[0].image' --output text
# both must show :<your-SHA>
```

### 4c. Bucket contents complete

```bash
aws s3 ls "s3://$ETL_BUCKET/ref/"      --profile ppcrv-prod    # MUST list ALL of:
#   candidates.csv  contest.csv  contest-names.json  parties.csv  precincts.csv  results.csv
aws s3 ls "s3://$ETL_BUCKET/uploads/"  --profile ppcrv-prod    # MUST list BOTH:
#   precincts.csv   results.csv
```

A missing `ref/` file will NOT fail loudly at upload time — it fails inside the task as a
misleading `403 Forbidden` ([Gotcha G1](#g1)).

### 4d. Optional byte-identity check (bucket SSE-KMS hides MD5s from ETags — download & hash)

```bash
mkdir -p /tmp/refcheck && aws s3 cp "s3://$ETL_BUCKET/ref/" /tmp/refcheck/ --recursive --profile ppcrv-prod
for f in parties contest precincts candidates results; do
  diff -q "/tmp/refcheck/$f.csv" "sample-csv/$f.csv" || echo "MISMATCH: $f.csv"
done && echo OK
```

---

## Step 1 — Upload ref CSVs to s3://…/ref/ (5 files)

From the repo root. **All five** CSVs + the contest-names map (idempotent overwrites):

```bash
aws s3 cp sample-csv/parties.csv     "s3://$ETL_BUCKET/ref/parties.csv"     --profile ppcrv-prod
aws s3 cp sample-csv/contest.csv     "s3://$ETL_BUCKET/ref/contest.csv"     --profile ppcrv-prod
aws s3 cp sample-csv/precincts.csv   "s3://$ETL_BUCKET/ref/precincts.csv"   --profile ppcrv-prod
aws s3 cp sample-csv/candidates.csv  "s3://$ETL_BUCKET/ref/candidates.csv"  --profile ppcrv-prod
aws s3 cp sample-csv/results.csv     "s3://$ETL_BUCKET/ref/results.csv"     --profile ppcrv-prod
aws s3 cp data/contest-names.json    "s3://$ETL_BUCKET/ref/contest-names.json" --profile ppcrv-prod
```

Why 5 CSVs and not 4: `load_ref_data.py` defines
`S3_DOWNLOAD_FILES = ("parties.csv","contest.csv","precincts.csv","candidates.csv","results.csv")`.
`results.csv` carries the `TOTALIZATION_ORDER` column that becomes `ref_candidates.position`
— the ballot position VCM receipt QR codes point at. Without it every candidate silently falls
back to CSV row order (script prints a WARNING) or the task hard-fails ([G1](#g1)).

<a id="g1"></a>

> ### ⚠️ Gotcha G1 — missing `ref/` key presents as `403 Forbidden`, not 404
> The load-ref **task role has no `s3:ListBucket`** by design (least privilege, exact-key GETs only).
> S3 semantics: HEAD/GET of a *nonexistent* key returns **404** if you may list the bucket, but
> **403 Forbidden** if you may not. So one forgotten file makes the whole task die with
> `botocore.exceptions.ClientError: An error occurred (403) when calling the HeadObject operation: Forbidden`
> even though IAM/KMS are perfectly fine. Diagnosis shortcut: compare `aws s3 ls s3://…/ref/`
> against the 5-file list above. Verified 2026-08-26: adding the missing `ref/results.csv` fixed it;
> a diagnostic run confirmed HEAD/GET on existing keys succeed with the same role.

## Step 2 — Run the load-ref task (`--fresh`)

The task definition's command is hardcoded to
`python scripts/load_ref_data.py --from-s3 s3://<bucket>/ref/ --fresh`
(every run = drop + recreate + reload). Launch:

```bash
aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition ppcrv-prod-load-ref \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'tasks[0].taskArn' --output text
```

Notes:
- Runs **inside the VPC** (private subnets + etl SG). Aurora is not publicly reachable
  (`allowed_cidr_blocks = []`) — you cannot run `load_ref_data.py` from your laptop against prod.
- Takes ~2–3 min total (Fargate pull dominates). Poll status:

```bash
TASK_ID=<arn-from-above>
aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$TASK_ID" \
  --region ap-southeast-1 --profile ppcrv-prod \
  --query 'tasks[0].[lastStatus,stopCode,stoppedReason]' --output json
```

Tail logs while it runs:

```bash
aws logs tail /ecs/ppcrv-prod-load-ref --follow --profile ppcrv-prod --region ap-southeast-1
```

Expected success output:

```
Downloaded 5 CSVs from s3://…/ref/ -> /tmp/ref_csvs_xxxxxxxx
Recreated tables (--fresh)
Loaded rows:
  ref_parties: 291
  ref_contests: 38
  ref_precincts: 5212
  ref_candidates: 147
```

Row counts scale with your dataset — what matters is **no traceback**, no
`WARNING: N candidate(s) … have no results.csv TOTALIZATION_ORDER entry` (that means positions
fell back to row order), and exit code 0
(`aws ecs describe-tasks … --query 'tasks[0].containers[0].exitCode'`).

Non-fresh variant (skip-if-loaded; rarely wanted for a refresh): override the command without
`--fresh` — see `docs/runbooks/etl-upload.md` §7b.

## Step 3 — Full ETL refresh run

The cloud ETL job has **no `--refresh` flag**: `run_etl_job.py` rewrites everything clean-slate on
every invocation (clean/stage dirs → aggregate → atomic EFS version swap → S3 sync → seed Redis →
GC old versions). Any manual run therefore *is* the `--refresh` equivalent. Two ways to trigger:

### Option A (recommended for operator refreshes): manual RunTask — deterministic, bypasses the trigger lock

```bash
JOB_ID="manual-refresh-$(date -u +%Y%m%dT%H%M%SZ)"
aws ecs run-task \
  --cluster "$CLUSTER" \
  --task-definition ppcrv-prod-etl \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --overrides "containerOverrides=[{name=\"etl\",environment=[
      {name=\"RESULTS_KEY\",value=\"uploads/results.csv\"},
      {name=\"PRECINCTS_KEY\",value=\"uploads/precincts.csv\"},
      {name=\"JOB_ID\",value=\"$JOB_ID\"}]}]" \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'tasks[0].taskArn' --output text
```

The three env vars are **required**: the task def intentionally omits
`RESULTS_KEY`/`PRECINCTS_KEY`/`JOB_ID` (the Lambda normally injects them per-run); without the
override the container exits 2 on missing required env.

If your new results export uses the legacy inline-name format you don't need anything extra; the
BARMM `CANDIDATE_CODE` format needs `ref/candidates.csv` (already guaranteed by Step 1).

### Option B: re-upload the canonical uploads (Lambda-triggered path)

```bash
aws s3 cp sample-csv/results.csv   "s3://$ETL_BUCKET/uploads/results.csv"   --profile ppcrv-prod
aws s3 cp sample-csv/precincts.csv "s3://$ETL_BUCKET/uploads/precincts.csv" --profile ppcrv-prod
```

Caveats: deduped by the Lambda's Redis `SETNX etl:trigger:lock` (TTL 300 s) — re-uploads within
5 min of the prior trigger are skipped (`skipped: lock held`). For an operator-driven refresh
prefer Option A.

### Monitor (either option)

Runtime scales with dataset size (reference: ~4–5 min wall for 241k result rows on
4 vCPU / 8 GB; the barangay GROUP BY is the heavy phase):

```bash
aws logs tail /ecs/ppcrv-prod-etl --follow --profile ppcrv-prod --region ap-southeast-1
```

Expected success tail:

```
Results cache version bumped to <N>
Parse history recorded: results.csv (SHA-256: …, rows: 241148)
=== ETL job SUCCESS ===
  job_id=manual-refresh-…
      national: … precinct: … (six level summaries)
  s3_objects_synced=228
GC removed retired EFS version v…
```

Failures publish to SNS topic `ppcrv-prod-etl-failures` → SQS DLQ
(`ppcrv-prod-etl-dlq-depth` alarm at ≥5 visible messages) and the task exits 1.

## 8. Verify success

```bash
# 1. Task exit codes are 0
aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$ETL_TASK_ID" \
  --region ap-southeast-1 --profile ppcrv-prod \
  --query 'tasks[0].containers[0].[exitCode,stopCode]' --output json

# 2. New EFS version is live (log shows "atomic activate"/version swap; GC removes the retired one)
#    and results:version incremented (visible in the seed log line above).

# 3. parse_history got the fresh row (surfaces as /api/last-updated):
aws athena start-query-execution \
  --query-string 'SELECT filename, csv_row_count, parsed_at, etl_version FROM "ppcrv"."parse_history" ORDER BY parsed_at DESC LIMIT 3' \
  --work-group ppcrv-prod \
  --result-configuration OutputLocation="s3://$ETL_BUCKET/athena-results/" \
  --profile ppcrv-prod --region ap-southeast-1
```

Application-level smoke: hit the public site/API — "last updated" should reflect the new
`parse_history` timestamp, and `/api/analytics/*` should serve the reseeded numbers
(API caches invalidated by the `results:version` bump).

## 9. Troubleshooting / gotchas

<a id="t1"></a>

### T1. Stale image (git HEAD ≠ SSM `etl_image_tag` ≠ newest ECR tag)
Your code changes are not in the container — the whole run would execute old logic. Fix:
```bash
SHA=$(git rev-parse --short HEAD)
ETL_ECR=023894313831.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/prod-etl
aws ecr get-login-password --region ap-southeast-1 --profile ppcrv-prod \
  | docker login --username AWS --password-stdin 023894313831.dkr.ecr.ap-southeast-1.amazonaws.com
docker build --platform linux/amd64 -f apps/etl/Dockerfile -t "$ETL_ECR:$SHA" .   # task defs are X86_64!
docker push "$ETL_ECR:$SHA"
aws ssm put-parameter --name /ppcrv/prod/etl-image-tag --type String --value "$SHA" \
  --overwrite --region ap-southeast-1 --profile ppcrv-prod
cd infra/terraform && terraform apply    # registers new task-def revisions pinned to $SHA
```
Then re-run Steps 2–3. (⚠️ `etl-upload.md` §2 says ARM64/Graviton — that predates the task defs'
`cpu_architecture = "X86_64"`; build amd64.)

### T2. Load-ref dies with `403 … HeadObject … Forbidden`
→ A required file is missing from `s3://…/ref/` (see [G1](#g1)). Cross-check the 6 objects
against §4c; upload the missing one; re-run. Do NOT "fix" by granting `s3:ListBucket`.

### T3. ETL container exits 2 immediately with missing-env error
You forgot the `containerOverrides` environment in Option A (RESULTS_KEY/PRECINCTS_KEY/JOB_ID).

### T4. Trigger skipped: `lock held`
Option B within 300 s of a previous trigger. Use Option A, or clear the lock:
`redis-cli -h "$REDIS" DEL etl:trigger:lock` (Redis is private — from a bastion/task, not laptop).

### T5. Aggregation OOM / DuckDB memory errors
Task is 4 vCPU / 8 GB with `DUCKDB_MEMORY_LIMIT=7GB`, `DUCKDB_WRITE_THREADS=1`,
`DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES=100000` (tuned; see task def comments). If a much larger
dataset OOMs, raise cpu/memory on `aws_ecs_task_definition.etl` in
`infra/terraform/modules/fargate-etl/main.tf` and `terraform apply`.

### T6. Cannot connect to Aurora/Redis from your machine
By design — both are private. All DB/cache-touching work happens in Fargate tasks inside the VPC.

### T7. Diagnostic trick: run ad-hoc code with the same role
The load-ref task def pins `entryPoint=["python"]`, so a `command` override becomes argv for
python — handy for in-VPC probes (e.g. `["-c", "<python code>"]`) that print caller identity or
test object access. Remember `RunTask` overrides support `command`/`environment` but **not**
`entryPoint`.

## 10. Safety, impact & rollback

- **`--fresh` DROPS the four ref tables** (`DROP TABLE … CASCADE`). During the ~seconds of
  drop/recreate/load, API endpoints reading them (`/api/precincts`, scan validation
  `validation_status`, candidate lookups) can error or see partial data. Schedule accordingly;
  the load itself takes seconds — total task time is dominated by image pull.
- **The ETL run is non-destructive to readers**: Parquet publishes to a new EFS
  `versions/v<epoch>/` with an atomic `current` symlink swap, and `results:version` is bumped
  LAST, so API consumers never observe half-published aggregates.
- **Idempotent**: both tasks are safe to re-run. A failed load-ref run leaves tables dropped —
  just re-run it (fix the root cause first, usually [G1](#g1)/T2). A failed ETL run leaves the
  previous EFS version active; re-running produces a new clean version.
- **Cancel a runaway task**: `aws ecs stop-task --cluster "$CLUSTER" --tasks <id> --profile ppcrv-prod --region ap-southeast-1`
- **Roll back data**: previous Parquet version stays on EFS until GC; ref tables can be restored
  by re-uploading the prior CSVs to `ref/` and re-running the load-ref task.
- **Cost note**: each run is a Fargate task (~$0.01 for load-ref @1 vCPU/2 GB; more for the ETL
  4 vCPU/8 GB run). No standing cost — there is no ECS service behind either family.

---

*Related docs: [etl.md](../etl.md) (module architecture) · [etl-upload.md](etl-upload.md)
(first-time deploy + Athena/DLQ ops) · [barmm-deploy.md](barmm-deploy.md)*
