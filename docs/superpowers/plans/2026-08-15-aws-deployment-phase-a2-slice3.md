# AWS Phase A.2 — Slice 3 (ETL pipeline) Implementation Plan

> **Executing agent:** use `superpowers:subagent-driven-development` (already selected). Slice 3 is implemented **on top of** the deployed Phase A + Slice 1 stack (state clean: `terraform plan` = no changes at branch base).
>
> **Pacing mandate:** writing files + `terraform validate` + `terraform plan` are read-only and run continuously per the skill. **`terraform apply`, `docker push`, and any destructive command pause for explicit human approval.**
>
> **Security:** never read `~/.aws/*`. Auth verified via `aws sts get-caller-identity --profile ppcrv-prod` → account `023894313831`.

## Reconciliation summary (Step 1)

Ground truth differs from the original Phase A doc in three ways (relevant to Slice 3):

1. **Slice 1 (UI) is Fargate `web` + CloudFront → ALB**, not S3 static export. No S3 UI bucket exists. Slice 3 creates its own S3 buckets — independent.
2. **ElastiCache is a `replication_group`** (single-node MVP). Slice 3 LPUSHes jobs to a Redis list key on it.
3. **A `query_editor` Secrets Manager secret already exists** in the aurora module — untouched by Slice 3.

VPC SGs present: `alb, api, aurora, redis, reset, web` — **no `etl` SG** (Slice 3 adds it). No Lambda / SNS / SQS / Athena / ETL task exist. ECR repo `ppcrv/etl` exists (empty). `terraform.tfvars` has no `etl_image_tag`.

`apps/etl` is a **working DuckDB aggregator** (not a stub), but local-only: `run_aggregation.py` takes 3 positional file paths, reads local CSVs, writes local Parquet, and does **no S3 I/O and no Redis I/O**. `apps/etl/Dockerfile` (the Phase A stub) `ENTRYPOINT`s that script with no args → it would exit non-zero on Fargate. Slice 3 keeps `aggregator.py` as the shared core and adds a new cloud orchestrator entrypoint; the local `scripts/run-aggregation-and-seed.sh` path is **untouched** (cloud flow is a separate trigger).

`apps/api/scripts/seed-redis.ts` is the canonical Redis-seed logic (queries Parquet via DuckDB → upserts `analytics:contests`, `analytics:geo:*`, `analytics:votes:*`, `analytics:undervotes:*`, bumps `results:version`, inserts `parse_history`). It is **reused verbatim** by the ETL image (bundled) — not ported, to avoid behavioral divergence (the API reads these exact key shapes).

The **API reads Parquet directly via DuckDB** at runtime (`results.service.ts:58`, `scan.service.ts:21/442`, `analytics.service.ts:209`, env `PARQUET_BASE_PATH`) **and reads ref tables from Aurora** (`ref_precincts` in `scan.service.ts`/`precinct.service.ts`, `ref_candidates` in `scan.service.ts`). Consequences locked in below.

## Locked design decisions

| Decision | Choice |
|---|---|
| API Parquet access | **EFS shared volume** — ETL writes 6-level Parquet to an EFS access point mounted at `PARQUET_BASE_PATH` on the API task (read-only). ETL also syncs Parquet to S3 for Athena + durability. Zero API code change. |
| ETL task shape | **One orchestration Fargate task** per upload — single multi-runtime image (python + node + awscli) runs download→aggregate→EFS+S3 sync→seed-redis→parse_history→version bump. RunTask on-demand from Lambda; no always-running service. |
| S3 trigger semantics | Overwrite-both-keys scheme. Lambda fires per `s3:ObjectCreated` under `uploads/`, filters to `results.csv` + `precincts.csv`, enqueues exactly one job only when both exist. Re-upload (same keys) → re-run, always clean-slate (`--refresh` equivalent). Bucket versioning on. |
| Redis role | Precomputed metric cache (unchanged). Parquet still read by the API via DuckDB on EFS. |
| `load_ref_data.py` | **Separate one-shot ECS task** (`ppcrv-prod-load-ref`). Out-of-band — run manually when ref data changes; loads `ref_parties/ref_contests/ref_precincts/ref_candidates` into Aurora from CSVs in the bucket `ref/` prefix. NOT part of the per-upload trigger. |
| DLQ/alerts | SNS topic `ppcrv-prod-etl-failures` + SQS DLQ + CloudWatch depth alarm. Lambda and ETL task publish failures to SNS. |
| Athena | Workgroup `ppcrv-prod` + Glue DB `ppcrv` over `s3://<etl-bucket>/parquet/`. Ad-hoc queries, read-only. |

## Cloud flow

```
operator uploads results.csv + precincts.csv → s3://<etl-bucket>/uploads/
   └─ Lambda ppcrv-prod-etl-trigger (S3:ObjectCreated, filtered to the 2 keys)
        ├─ both keys present? no  → no-op (wait for the other file)
        └─ yes → LPUSH job{results_key, precincts_key, sha, ts} to Redis list `etl:jobs`
                 → ecs:RunTask ppcrv-prod-etl (Fargate, private subnets, etl_sg, EFS RW mount)
                       ├─ download results.csv + precincts.csv from S3 → /tmp
                       ├─ aggregate_all_levels(results, precincts, output_dir=/mnt/parquet)  # reuses apps/etl/src/etl/aggregator.py
                       ├─ aws s3 sync /mnt/parquet → s3://<etl-bucket>/parquet/   (for Athena + durability)
                       ├─ node ts-node /seed/seed-redis.ts   # REDIS_URL, PARQUET_BASE_PATH=/mnt/parquet, CSV_PATH=/tmp/results.csv, CONTEST_NAMES_PATH=/tmp/contest-names.json
                       │     → upserts analytics:* Redis keys + bumps results:version + inserts parse_history (Aurora)
                       └─ on any failure → publish to SNS → SQS DLQ → alarm
operator (separate, manual): upload 4 ref CSVs to s3://<etl-bucket>/ref/ → run-task ppcrv-prod-load-ref → Aurora ref tables
```

## ⚠️ Non-destructive vs destructive command boundary (per human pacing mandate)

| Allowed continuously (read-only) | **PAUSE for approval** |
|---|---|
| `terraform fmt`, `terraform validate`, `terraform plan` | `terraform apply`, `terraform destroy`, `terraform state ...` mutations |
| writing/editing source + Terraform files | `docker push …` to ECR |
| `docker build` locally | any `aws ... create/put/delete` mutation (other than `sts get-caller-identity`) |
| `aws sts get-caller-identity --profile ppcrv-prod` | `aws ecs run-task`, `aws lambda invoke` |

---

## Task list (sequential; each dispatched as a fresh implementer subagent + task reviewer)

### S3.1 — ETL app: cloud orchestrator + Dockerfile (no AWS dependency; `docker build` validates)

**Files:**
- NEW `apps/etl/scripts/run_etl_job.py` — orchestrator entrypoint. Env contract (exact names):
  - `S3_BUCKET` — etl bucket name
  - `RESULTS_KEY` — S3 key for results CSV (e.g. `uploads/results.csv`)
  - `PRECINCTS_KEY` — S3 key for precincts CSV (e.g. `uploads/precincts.csv`)
  - `CONTEST_NAMES_KEY` — S3 key for `contest-names.json` (e.g. `ref/contest-names.json`)
  - `PARQUET_BASE_PATH` — EFS mount path (RW) e.g. `/mnt/parquet`
  - `REDIS_URL` — ElastiCache (from SSM)
  - `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD` — Aurora (from SSM)
  - `ETL_VERSION` — integer, written to `parse_history.etl_version`
  - `SNS_TOPIC_ARN` — failure sink (optional; best-effort publish)
  - `JOB_ID` — opaque id for log correlation (from Lambda)
  - Behavior: download 3 objects from S3 to `/tmp`, call `aggregate_all_levels(csv_path=/tmp/results.csv, precincts_path=/tmp/precincts.csv, output_dir=PARQUET_BASE_PATH)` (reuses `src.etl.aggregator`), `--refresh` semantics (clear `PARQUET_BASE_PATH` level dirs first), `boto3` sync of `/mnt/parquet` to `s3://S3_BUCKET/parquet/`, then `subprocess.run(["node","--experimental-strip-types","/seed/seed-redis.ts"])` with `REDIS_URL`/`PARQUET_BASE_PATH`/`CSV_PATH=/tmp/results.csv`/`CONTEST_NAMES_PATH=/tmp/contest-names.json` env, then exit 0. On uncaught exception → best-effort SNS publish + exit 1. Idempotent re-run.
- REWRITE `apps/etl/Dockerfile` — multi-runtime base `python:3.12-slim`:
  - `apt-get install -y nodejs npm` (Debian bookworm node 18 is fine for ts-node + `@duckdb/node-api` + ioredis + pg) + `pip install duckdb psycopg2-binary pyarrow redis boto3` (keep existing pins)
  - `npm install -g ts-node typescript` ; create `/seed` dir with `package.json` + `tsconfig.json`, `npm install @duckdb/node-api ioredis pg @types/node` into `/seed`
  - copy `apps/api/scripts/seed-redis.ts` → `/seed/seed-redis.ts` **at build time** (single source of truth; a Makefile/build step keeps them in sync — note in slice doc that `apps/api/scripts/seed-redis.ts` is canonical; the Dockerfile copies it verbatim)
  - copy `apps/etl/src`, `apps/etl/scripts` (+ new orchestrator); `ENV PYTHONPATH=/app/src`
  - `ENTRYPOINT ["python","scripts/run_etl_job.py"]`
- NEW minimal test: `apps/etl/tests/test_run_etl_job.py` — mock `boto3` + `subprocess` + `aggregator` asserts the orchestrator calls the right steps in order, handles missing files, publishes SNS on failure. (pytest, mock-only — runs without S3/Redis.)
- Keep `apps/etl/scripts/run_aggregation.py` **unchanged** (local CLI path still works).

**Verify (continuous, read-only):** `docker build -f apps/etl/Dockerfile -t ppcrv-etl:test .` succeeds; `pytest apps/etl/tests -v` passes (incl. new test).

### S3.2 — EFS + vpc delta + wire into fargate-api (read-only `validate`)

- NEW `infra/terraform/modules/efs/{main,variables,outputs}.tf`:
  - `aws_efs_file_system` `ppcrv-prod-etl` (encrypted, KMS = secrets CMK)
  - `aws_efs_mount_target` ×2 (one per private subnet AZ)
  - `aws_efs_access_point` `parquet` (root_path `/parquet`, posix user uid/gid matching API+ETL containers — use a fixed gid e.g. `1001`, uid `1001`; set container `user` accordingly or rely on default root → use `root_directory { path="/parquet" creation_io_owner_uid=1001 creation_io_owner_gid=1001 creation_io_permissions="0755" }`)
  - Outputs: `fs_id`, `access_point_arn`, `access_point_id`
- vpc module delta (`modules/vpc/main.tf` + `outputs.tf`):
  - NEW SG `etl_sg` — ingress none; egress all (reaches S3/Redis/Aurora)
  - INGRESS on `redis_sg`: allow `6379` from `etl_sg` + from a new `lambda_sg` (S3.6) — **additive**, do not remove existing `api_sg` rule
  - NEW `aws_vpc_endpoint` S3 gateway (Gateway type, free) on the VPC for `parquet/`+`uploads/` reads from private subnets without NAT egress (route table associations both private). Lower egress cost + in-network.
  - Outputs add: `etl_sg_id`, `lambda_sg_id`
- fargate-api delta (existing `modules/fargate-api/main.tf`):
  - add `efs_volume` block (name `parquet`, `efs_volume_configuration { file_system_id, transit_encryption="ENABLED", authorization_config{ access_point_id, iam="ENABLED" } }`) to the API task def
  - add `mount_points` entry on the api container: `source_volume="parquet"`, `container_path=var.parquet_base_path` (default `/mnt/parquet`), `read_only=true`
  - add env `PARQUET_BASE_PATH=var.parquet_base_path` to the api container environment
  - task role: grant `elasticfilesystem:ClientRootAccess`/`ClientMount`/`ClientWrite` (read needs `ClientRootAccess`+`ClientMount`, not Write) on the FS ARN — **read-only**
  - new variables on fargate-api module: `efs_file_system_id`, `efs_access_point_id`, `parquet_base_path` (default `/mnt/parquet`)
- `terrafor validate` clean. (`terraform plan` will show the EFS + API-task-def delta + the vpc delta — **no apply yet**.)

### S3.3 — ETL storage (S3 + Athena + Glue)

- NEW `infra/terraform/modules/etl-storage/{main,variables,outputs}.tf`:
  - `aws_s3_bucket` `ppcrv-etl-<acct>-<region>` — versioning on, SSE-KMS (secrets CMK), public-access-blocked, lifecycle (parquet/ + uploads/ transitions, `athena-results/` expire 30d)
  - `aws_s3_bucket_public_access_block`, `_versioning`, `_server_side_encryption_configuration`, `_lifecycle_configuration`
  - `aws_athena_workgroup` `ppcrv-prod` — result location `s3://<bucket>/athena-results/`, enforce_workgroup_configuration=true, publish metrics
  - `aws_glue_catalog_database` `ppcrv`
  - `aws_glue_catalog_table` `results` over `s3://<bucket>/parquet/` — external, Hive-partitioned by `level` (or per-level tables: `results_national`, `results_region`, …) — start with one table `results_all` partitioned by `level` + `contest_code` using a Glue crawler is simpler; choose: define a **Glue crawler** `ppcrv-parquet-crawler` targeting `s3://<bucket>/parquet/` with a schedule `cron(0 1 * * ? *)` and `CrawlNewObjects` classifier, plus the database. Crawler auto-discovers schema + partitions — less brittle than hand-defined table for 6 levels. **Use the crawler.**
  - IAM: Athena workgroup runs as the caller (caller pays) — no dedicated role needed for ad-hoc. Crawler needs a role with `s3:GetObject/ListBucket` on the bucket + `glue:*` on the DB — create `aws_iam_role` `ppcrv-etl-crawler` + inline policy.
  - Outputs: `bucket_id`, `bucket_arn`, `bucket_name`, `athena_workgroup`, `glue_database_name`
- `terraform validate` clean.

### S3.4 — ETL messaging (SNS + SQS DLQ + alarm)

- NEW `infra/terraform/modules/etl-messaging/{main,variables,outputs}.tf`:
  - `aws_sns_topic` `ppcrv-prod-etl-failures` (KMS = secrets CMK)
  - `aws_sqs_queue` `ppcrv-prod-etl-dlq` (redrive allow policy, kms)
  - `aws_sns_topic_subscription` SQS (the DLQ subscribes to the topic — topic → SQS)
  - `aws_sqs_queue_policy` allowing the SNS topic to send to the DLQ
  - `aws_cloudwatch_metric_alarm` on `ApproximateNumberOfMessagesVisible` of the DLQ (threshold 5, 1 datapoint/5min) → SNS (email subscription left as an output/variable `alert_email` optional)
  - Outputs: `topic_arn`, `dlq_url`, `dlq_arn`
- `terraform validate` clean.

### S3.5 — ETL Fargate task module (RunTask on-demand; no service)

- NEW `infra/terraform/modules/fargate-etl/{main,variables,outputs}.tf`:
  - `aws_cloudwatch_log_group` `/ecs/ppcrv-prod-etl` (retention 14)
  - `aws_iam_role` `ppcrv-prod-etl-exec` — trust ecs-tasks, attach `AmazonECSTaskExecutionRolePolicy`, inline `ssm:GetParameters` on `/ppcrv/prod/*` + `kms:Decrypt` (reuse the fargate-api exec SSM pattern), `ecr:BatchGetImage`/`GetDownloadUrlForLayer` on etl repo, `elasticfilesystem:Client*` + `ClientMount` + `ClientWrite` on the FS ARN (ETL writes)
  - `aws_iam_role` `ppcrv-prod-etl-task` — runtime role: `s3:GetObject/PutObject/ListBucket/DeleteObject` on the etl bucket, `elasticfilesystem:ClientRootAccess/ClientMount/ClientWrite` (RW), `sns:Publish` on the failure topic, CloudWatch Logs put, `kms:Decrypt` (for SSM-resolved secrets at runtime if needed — probably not). **No Aurora/RDS access beyond what PG creds give** (it uses PG creds to insert parse_history — that's DB-layer auth, not IAM).
  - `aws_ecs_task_definition` `ppcrv-prod-etl`:
    - `runtime_platform { operating_system_family="LINUX", cpu_architecture="ARM64" }` (matches Apple-Silicon local build — same amendment as Phase A)
    - `requires_compatibilities=["FARGATE"]`, `network_mode="awsvpc"`, `cpu="2048"`, `memory="4096"` (aggregation of 24M rows needs ~6GB per USE.md — bump memory to `8192` if validate allows Fargate max 30GB; cpu `2048`=2 vCPU). **Tune at apply; start `cpu=4096, memory=8192`.**
    - `execution_role_arn`, `task_role_arn`
    - `volume { name="parquet", efs_volume_configuration{ file_system_id, transit_encryption="ENABLED", authorization_config{ access_point_id, iam="ENABLED" } } }`
    - container `etl`: image `${var.ecr_etl_uri}:${var.etl_image_tag}`, `mount_points=[{sourceVolume="parquet", containerPath=var.parquet_base_path, readOnly=false}]`, env block (`S3_BUCKET`, `RESULTS_KEY`, `PRECINCTS_KEY`, `CONTEST_NAMES_KEY`, `PARQUET_BASE_PATH`, `REDIS_URL`, `PGHOST`, `PGDATABASE`, `PGUSER`, `ETL_VERSION`) — secrets (`PGPASSWORD`) from SSM via ECS secrets block, `logConfiguration` awslogs `/ecs/ppcrv-prod-etl`
  - NO `aws_ecs_service` (RunTask on demand from Lambda).
  - Outputs: `task_definition_arn`, `task_definition_family`, `log_group_name`, `etl_sg_id` (etl_sg comes from vpc; re-export for clarity), `cluster_name` (reuse fargate-api cluster)
- NEW var `etl_image_tag` in root `variables.tf` + `terraform.tfvars` (placeholder; set at push time).
- `main.tf` root: add `module "fargate_etl"` composition block.
- `terraform validate` clean.

### S3.6 — ETL Lambda trigger module

- NEW `infra/terraform/modules/etl-trigger/{main,variables,outputs}.tf`:
  - `aws_security_group` `ppcrv-prod-etl-lambda` — in VPC, egress all (to S3 via VPC endpoint + to Redis 6379 + to ECS API). vpc delta already opens redis_sg 6379 from `lambda_sg`.
  - `aws_iam_role` `ppcrv-prod-etl-trigger` — trust lambda, inline: `logs:CreateLogStream/PutLogEvents`, `ec2:CreateNetworkInterface/DeleteNetworkInterface/DescribeNetworkInterfaces` (VPC lambda), `ecs:RunTask` + `iam:PassRole` on the ETL exec+task roles, `ssm:GetParameters` for REDIS_URL (or pass REDIS_URL via env from SSM resolution at build? — Lambda reads REDIS_URL from SSM at runtime), `kms:Decrypt`, `s3:GetObject/ListBucket` (to check both keys exist), `sns:Publish`
  - `aws_lambda_function` `ppcrv-prod-etl-trigger` — runtime python3.12, handler `index.handler`, vpc_config (private subnets + lambda SG), env (`REDIS_URL` from SSM, `ECS_CLUSTER`, `ECS_TASK_DEFINITION`, `ECS_SUBNETS` csv, `ECS_SG`, `S3_BUCKET`, `SNS_TOPIC_ARN`), timeout 30, memory 256. Code: zipped from `apps/etl/lambda/` (NEW `apps/etl/lambda/index.py`).
  - `aws_lambda_permission` allowing `s3` service to invoke the function from the etl bucket
  - `aws_s3_bucket_notification` on the etl bucket: `lambda_function { events=["s3:ObjectCreated:*"], filter_prefix="uploads/", filter_suffix=".csv", lambda_function_arn }`
  - NEW `apps/etl/lambda/index.py` — handler(event, context): parse S3 records, filter to keys ending `results.csv`/`precincts.csv`; HEAD both keys via boto3; if either missing → return (wait for other); else `redis.lpush('etl:jobs', job_json)` then `ecs:RunTask` with `containerOverrides` env ({RESULTS_KEY, PRECINCTS_KEY, JOB_ID}); on exception → `sns.publish` + raise. Idempotent-ish (ECS de-dup not guaranteed; acceptable).
  - NEW unit test `apps/etl/tests/test_lambda_trigger.py` (mock boto3 + redis).
  - Outputs: `function_arn`, `function_name`, `lambda_sg_id`
- `terraform validate` clean.

### S3.7 — Ref-data one-shot task (separate)

- NEW `infra/terraform/modules/load-ref-task/{main,variables,outputs}.tf`:
  - `aws_iam_role` exec `ppcrv-prod-load-ref-exec` (ECR pull, SSM PG password, logs) + task role `ppcrv-prod-load-ref-task` (s3:GetObject/ListBucket on `ref/` prefix)
  - `aws_ecs_task_definition` `ppcrv-prod-load-ref` — ARM64, awsvpc, no service, no EFS, container `load-ref` image `${ecr_etl_uri}:${load_ref_image_tag}` (a slim python image with psycopg2+boto3+duckdb running `load_ref_data.py` pointed at /tmp ref CSVs downloaded from S3 `ref/`). `CONFIRM`-style gate optional (it's idempotent upsert/skip; less dangerous than reset)
  - Log group `/ecs/ppcrv-prod-load-ref`
  - Outputs: `task_definition_arn`
- `apps/etl/Dockerfile.loadref` (or reuse main ETL image with command override `python scripts/load_ref_data.py ...`) — preferred: **reuse the main ETL image** via RunTask command override `["python","scripts/load_ref_data.py","--from-s3","s3://<bucket>/ref/"]`. Requires extending `load_ref_data.py` to read from S3 ref prefix (small additive change behind a `--from-s3` flag; local path still default). So S3.7 = small `load_ref_data.py` enhancement + the Terraform task def. Keep it lean.
- `terraform validate` clean.

### S3.8 — Wiring, tfvars, outputs, runbook; read-only `plan` for approval

- root `main.tf`: compose `module "efs"`, `module "etl_storage"`, `module "etl_messaging"`, `module "fargate_etl"`, `module "etl_trigger"`, `module "load_ref_task"` with correct `depends_on` chains (etl_trigger depends on etl_storage + fargate_etl + etl_messaging + secrets; fargate_etl depends on efs + ecr + secrets + elasticache + aurora).
- root `variables.tf`: add `etl_image_tag` (string), `load_ref_image_tag`, `parquet_base_path` (default `/mnt/parquet`), `alert_email` (optional, default `""`).
- `terraform.tfvars` + `.example`: add the new vars.
- root `outputs.tf`: `etl_bucket_name`, `athena_workgroup`, `etl_task_definition_arn`, `etl_dlq_url`, `etl_failure_topic_arn`, `lambda_trigger_name`.
- NEW `docs/runbooks/etl-upload.md` — how to upload a dataset (overwrite `results.csv`+`precincts.csv` to `s3://<etl-bucket>/uploads/`), how to refresh ref data (upload 4 CSVs to `ref/` + run `aws ecs run-task ppcrv-prod-load-ref`), how to query via Athena (`SELECT ... FROMAwsDataCatalog.ppcrv.results_all`), how to inspect the DLQ.
- `terraform fmt -check`, `terraform validate` clean, `terraform plan` (read-only) — paste the summary for approval.

### S3.9 — Build + push images (commands; run after approval)

```
aws ecr get-login-password --region ap-southeast-1 --profile ppcrv-prod | \
  docker login --username AWS --password-stdin 023894313831.dkr.ecr.ap-southeast-1.amazonaws.com

docker build -f apps/etl/Dockerfile -t 023894313831.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/etl:<sha> .
docker push 023894313831.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/etl:<sha>
# (load-ref reuses the etl image; no separate push)
```
Need docker buildx for ARM64 if building on Apple Silicon — already native arm64, plain `docker build` produces arm64. Set `etl_image_tag=<sha>` in tfvars.

### S3.10 — `terraform apply` — **PAUSE for explicit human approval**

Final sequence (each is a checkin point, but apply is the only one needing approval; I'll present the plan once and wait):

```
cd infra/terraform
bash scripts/check-account.sh                 # confirms account 023894313831
terraform validate
terraform plan -out=slice3.tfplan             # review; present summary to human
# ▶ AWAIT APPROVAL ◀
terraform apply slice3.tfplan
# post-apply smoke (read-only):
aws s3 ls s3://<etl-bucket>/ --profile ppcrv-prod
aws ecs describe-task-definition --task-definition ppcrv-prod-etl --profile ppcrv-prod
# then upload a test results.csv+precincts.csv → watch Lambda logs → watch /ecs/ppcrv-prod-etl logs
# then verify Redis keys + results:version bump + Aurora parse_history row
```

## Open risks / notes carried forward

- Single-runtime-vs-port tradeoff resolved: **multi-runtime ETL image** (python+node) to reuse canonical `seed-redis.ts` verbatim — no logic duplication, single task. The image is heavier (~400MB) but acceptable for an on-demand task.
- Memory tuning: aggregator's `memory_limit='6GB'` (USE.md) must fit the Fargate task; ETL task starts at `cpu=4096, memory=8192` and is tunable without code change.
- `seed-redis.ts` `CONTEST_NAMES_PATH` is computed from PARQUET_BASE; the orchestrator overrides it explicitly via env (downloads `contest-names.json` from S3 `ref/`) so the in-container path math doesn't break.
- EFS access point posix uid/gid must match between API (reader) and ETL (writer); wiring this across the two task defs is the most error-prone part of S3.2 — the task reviewer must verify read/write both mount the same AP with compatible uids.
- Phase A `query_editor` Secrets Manager secret and the existing ElastiCache `replication_group` are left untouched.