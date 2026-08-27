# ETL Upload Runbook — Phase A.2 Slice 3 (ETL pipeline)

> How to ship + run the ETL pipeline. The ETL flow is **push-driven by the operator**: you build + push a Docker image, then upload CSVs to the ETL S3 bucket; a Lambda fires on `s3:ObjectCreated` under `uploads/`, dedups via a Redis `SETNX` lock, enqueues an audit job, and `ecs:RunTask`s an on-demand Fargate task that downloads → aggregates (DuckDB) → syncs Parquet to EFS (read by the API) + S3 (Athena) → seeds Redis caches → bumps `results:version` → inserts `parse_history`. Failures publish to an SNS topic fanned out to an SQS DLQ with a depth alarm.

**Audience:** operator with `ppcrv-prod` AWS profile + repo access.
**Region:** `ap-southeast-1`. **Branch:** `feature/aws-planning`.
**ECR repo:** `ppcrv/etl` (URI from `terraform -chdir=infra/terraform output -raw etl_bucket_name` is the bucket; the ETL ECR URI is `module.ecr.repository_uris["etl"]` — `023894313831.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/etl`).
**Account:** `023894313831` (verify with `aws sts get-caller-identity --profile ppcrv-prod --query Account --output text`).

---

## Architecture (one operator upload → one ETL run)

```
operator uploads results.csv + precincts.csv → s3://<etl-bucket>/uploads/
   └─ Lambda ppcrv-prod-etl-trigger (S3:ObjectCreated uploads/*.csv)
        ├─ HEAD both keys; either missing → no-op (wait for the other)
        └─ both present → SETNX etl:trigger:lock NX EX 300 (5min dedup)
             ├─ lock held → skipped (the prior run still owns it)
             └─ lock acquired → LPUSH job audit to etl:jobs → ecs:RunTask ppcrv-prod-etl
                   ├─ download CSVs → /tmp
                   ├─ aggregate_all_levels → /mnt/parquet (EFS RW)
                   ├─ aws s3 sync /mnt/parquet → s3://<bucket>/parquet/   (Athena + durability)
                   ├─ ts-node /seed/seed-redis.ts  → analytics:* keys + results:version + parse_history
                   └─ on failure → SNS → SQS DLQ → depth alarm (email if alert_email set)
operator (separate, manual): upload 4 ref CSVs → s3://<bucket>/ref/ → run-task ppcrv-prod-load-ref → Aurora ref tables
```

---

## 0. Prerequisite — one-time vendoring step (CRITICAL)

The S3-trigger Lambda bundles its Python deps from a vendored `vendor/` dir that `data.archive_file` zips at **plan + apply time**. Terraform `validate` does NOT execute `archive_file`, so a missing `vendor/redis` is INVISIBLE to validate — you only discover it at invoke time as `ModuleNotFoundError: No module named 'redis'` (the trigger then never fires and no ETL run happens).

Run this **BEFORE** `terraform plan` / `terraform apply`, and after any change to `apps/etl/lambda/requirements.txt`:

```bash
pip install --target apps/etl/lambda/vendor/ -r apps/etl/lambda/requirements.txt

# pre-apply gate (S3.10): fail fast if redis is missing
test -f apps/etl/lambda/vendor/redis/__init__.py \
  || { echo "vendor/redis missing — run the pip install step first"; exit 1; }
```

`vendor/` is gitignored — every operator must run this locally before applying. CI should run it too.

---

## 1. Resolve live values

All commands below use shell variables resolved from Terraform outputs (live values live in Terraform state, not in this doc). Run once per session:

```bash
cd infra/terraform && terraform init          # if not already
ETL_BUCKET=$(terraform output -raw etl_bucket_name)
DLQ_URL=$(terraform output -raw etl_dlq_url)
TASK_DEF_ARN=$(terraform output -raw etl_task_definition_arn)
LOADREF_TASK_ARN=$(terraform output -raw load_ref_task_definition_arn)
LAMBDA_NAME=$(terraform output -raw lambda_trigger_name)
REDIS=$(terraform output -raw redis_primary_endpoint)
CLUSTER=$(terraform output -raw ecs_cluster_name)
ETL_SG=$(terraform output -raw etl_sg_id)
SUBNETS_CSV=$(terraform output -raw private_subnet_ids_csv)   # CSV string for run-task --network-configuration
echo "bucket=$ETL_BUCKET  dlq=$DLQ_URL  etl_sg=$ETL_SG  subnets=$SUBNETS_CSV"
```

> `private_subnet_ids` (tuple) can't be used with `-raw`; use `private_subnet_ids_csv` (a joined string output added for this purpose).

---

## 2. Build + push the ETL image (S3.9)

From the **repo root** (the Dockerfile expects the monorepo context). The image is multi-runtime (python + node + awscli) and **ARM64** (Fargate Graviton — Apple Silicon builds natively).

```bash
SHA=$(git rev-parse --short HEAD)
ETL_ECR=023894313831.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/etl

aws ecr get-login-password --region ap-southeast-1 --profile ppcrv-prod \
  | docker login --username AWS --password-stdin 023894313831.dkr.ecr.ap-southeast-1.amazonaws.com

docker build --platform linux/arm64 -f apps/etl/Dockerfile -t "$ETL_ECR:$SHA" .
docker push "$ETL_ECR:$SHA"
```

Optional smoke (the entrypoint exits non-zero without env; expect exit ~2):
```bash
docker run --rm "$ETL_ECR:$SHA" 2>&1 | tail -3   # prints missing-env error → image is wired correctly
```

> The `load-ref` task **reuses this same image** with an ECS `command` override (`scripts/load_ref_data.py --from-s3 ...`). No separate image push.

## 3. Set `etl_image_tag` in tfvars

Edit `infra/terraform/terraform.tfvars` and replace the placeholder:

```hcl
etl_image_tag = "<SHA>"     # the SHA you just pushed
```

Both `module.fargate_etl` and `module.load_ref_task` consume `var.etl_image_tag` — one tag drives both task defs.

## 4. Apply (PAUSE for human approval)

```bash
cd infra/terraform
PPCRV_ACCOUNT_ID=023894313831 bash scripts/check-account.sh   # confirms account 023894313831
terraform validate
terraform plan                # review the diff (see S3.8 report summary)
# ▶ AWAIT APPROVAL ◀
terraform apply
```

> ⚠️ The first Slice 3 apply also **rolling-redeploys the API service**: wiring the EFS volume + read-only `/mnt/parquet` mount + `PARQUET_BASE_PATH` env into the existing `ppcrv-prod-api` task def creates a new revision and the API service rolls (min_healthy 100 / max 200 → zero-downtime, ~2 min). This is expected and acceptable — no API code changes; the API merely gains a read-only EFS mount it will use to read Parquet.
>
> ⚠️ The apply also REPLACES the secrets CMK key policy (a new `aws_kms_key_policy` resource overwrites the Phase A default account-root key policy with an explicit 2-statement policy that preserves IAM delegation and adds the SNS-encrypted-SQS-fanout grant). All Phase A KMS users keep working (Statement 1 = root → `kms:*` → IAM delegation).

## 5. Triggering an ETL run (operator)

The trigger fires per `s3:ObjectCreated` under `uploads/` filtered to `.csv`. Upload **both** canonical keys (overwriting both):

```bash
aws s3 cp results.csv   "s3://$ETL_BUCKET/uploads/results.csv"   --profile ppcrv-prod
aws s3 cp precincts.csv  "s3://$ETL_BUCKET/uploads/precincts.csv"  --profile ppcrv-prod
```

The Lambda fires per ObjectCreated, HEADs both keys, and only enqueues a run when both exist. Watch it:

```bash
aws logs tail /aws/lambda/ppcrv-prod-etl-trigger --follow --profile ppcrv-prod --region ap-southeast-1
# then the ETL task logs:
aws logs tail /ecs/ppcrv-prod-etl --follow --profile ppcrv-prod --region ap-southeast-1
```

## 6. Re-run / dedup note (from the 300s SETNX lock)

The Lambda dedupes same-key re-uploads for **5 minutes** via `SETNX etl:trigger:lock NX EX 300`. Re-uploading the same two keys within 5 min of the prior trigger is **skipped** (the log shows `skipped: lock held`).

To **force a re-run within 5 min**:
```bash
redis-cli -h "$REDIS" DEL etl:trigger:lock       # then re-upload both keys
# — or — wait for the 300s TTL to expire and re-upload.
```

A stray non-canonical `uploads/*.csv` event (e.g. a mistakenly-uploaded `notes.csv`) will idempotently re-trigger a run **only if both canonical files already exist** — harmless (it just produces a fresh run with the existing canonical keys; the run is clean-slate).

## 7. Refreshing reference data (separate, manual — from S3.7)

> ⚠️ **Stale below — prefer [fresh-db-and-etl-refresh.md](fresh-db-and-etl-refresh.md)** for any
> "reload ref data + full ETL refresh" operation. Since PR #71 (BARMM-QR), the loader also requires
> `ref/results.csv` (5 CSVs, for `TOTALIZATION_ORDER` → `ref_candidates.position`); a missing file
> surfaces as a misleading `403 Forbidden`. The upload list here predates that change.

The ref CSVs (`parties.csv`, `contest.csv`, `precincts.csv`, `candidates.csv` — **plus `results.csv`**, see the warning above) feed Aurora's `ref_parties / ref_contests / ref_precincts / ref_candidates` tables used by the API's `scan`/`precinct` services. This is **out-of-band** — not part of the per-upload trigger. Run it when ref data changes.

```bash
aws s3 cp parties.csv     "s3://$ETL_BUCKET/ref/parties.csv"     --profile ppcrv-prod
aws s3 cp contest.csv     "s3://$ETL_BUCKET/ref/contest.csv"     --profile ppcrv-prod
aws s3 cp precincts.csv   "s3://$ETL_BUCKET/ref/precincts.csv"   --profile ppcrv-prod
aws s3 cp candidates.csv  "s3://$ETL_BUCKET/ref/candidates.csv"  --profile ppcrv-prod
aws s3 cp results.csv     "s3://$ETL_BUCKET/ref/results.csv"     --profile ppcrv-prod   # REQUIRED since PR #71
```

Then run the one-shot load-ref task (its `command` is hardcoded to `load_ref_data.py --from-s3 s3://<bucket>/ref/ --fresh` — so every run does a drop+recreate+reload; see §7b for a non-fresh skip-if-loaded variant):

```bash
aws ecs run-task \
  --cluster ppcrv-prod \
  --task-definition ppcrv-prod-load-ref \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --profile ppcrv-prod --region ap-southeast-1
```

`$SUBNETS_CSV` and `$ETL_SG` come from §1 (`terraform output -raw private_subnet_ids_csv` / `etl_sg_id`). Tail the logs:
```bash
aws logs tail /ecs/ppcrv-prod-load-ref --follow --profile ppcrv-prod --region ap-southeast-1
```

### 7b. Non-fresh ref load (skip if already loaded — `containerOverrides`)

The task def's `command` always passes `--fresh` (drop+reload). To run a **skip-if-loaded** instead (no `--fresh` — the script returns early if `ref_parties` already has rows), override the container command at run time:

```bash
aws ecs run-task \
  --cluster ppcrv-prod \
  --task-definition ppcrv-prod-load-ref \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --overrides 'containerOverrides=[{name="load-ref",command=["scripts/load_ref_data.py","--from-s3","s3://'"$ETL_BUCKET"'/ref/"]}]' \
  --profile ppcrv-prod --region ap-southeast-1
```

The `containerOverrides.command` replaces the task def's `--fresh` command; the `--from-s3` prefix still points at your ref data.

## 8. Querying via Athena

Athena reads Parquet from `s3://<etl-bucket>/parquet/` (Glue crawler `ppcrv-prod-parquet` runs daily at 01:00 UTC, `CRAWL_EVERYTHING` — auto-discovers schema + partitions; the table name(s) are crawler-assigned). The workgroup `ppcrv-prod` enforces result location `s3://<etl-bucket>/athena-results/`.

> ⚠️ The Glue crawler auto-names the table — list it before querying:
> ```bash
> aws glue get-tables --database-name ppcrv --profile ppcrv-prod --region ap-southeast-1 --query 'TableList[].Name'
> ```
> The table is typically `results_all` (partitioned by `level` + `contest_code`), but the name may vary.
>
> **After your first ETL upload** (before the daily 01:00 UTC crawl runs), the Glue table doesn't exist yet — run the crawler manually so Athena can query immediately:
> ```bash
> aws glue start-crawler --name ppcrv-prod-parquet --profile ppcrv-prod --region ap-southeast-1
> # poll until STOPPING -> READY (takes ~1-3 min for the first run):
> aws glue get-crawler --name ppcrv-prod-parquet --query 'Crawler.State' --profile ppcrv-prod --region ap-southeast-1
> aws glue get-tables --database-name ppcrv --query 'TableList[].Name' --profile ppcrv-prod --region ap-southeast-1
> ```

```bash
aws athena start-query-execution \
  --query-string 'SELECT contest_code, SUM(total_votes) FROM "ppcrv"."results_all" GROUP BY contest_code' \
  --work-group ppcrv-prod \
  --result-configuration OutputLocation=s3://$ETL_BUCKET/athena-results/ \
  --profile ppcrv-prod --region ap-southeast-1
# then GetQueryResults with the returned QueryExecutionId
```

> Athena runs as the **caller**. SSE-KMS-encrypted Parquet decrypt needs `kms:Decrypt` on the secrets CMK — the operator's `ppcrv-prod` profile has AdminAccess so ad-hoc queries work; if you create a dedicated Athena-only IAM user, grant it `kms:Decrypt` on the secrets CMK ARN (see `terraform output` for the key — not output by default; query SSM/the console).

## 9. Inspecting failures (DLQ + alarm)

```bash
aws sqs get-queue-attributes --queue-url "$DLQ_URL" \
  --attribute-names ApproximateNumberOfMessagesVisible --profile ppcrv-prod --region ap-southeast-1

aws sqs receive-message --queue-url "$DLQ_URL" --max-number-of-messages 10 --profile ppcrv-prod --region ap-southeast-1
# Drain after triage (only once you've captured the failure bodies):
aws sqs delete-message --queue-url "$DLQ_URL" --receipt-handle <handle> --profile ppcrv-prod --region ap-southeast-1
```

The depth alarm `ppcrv-prod-etl-dlq-depth` fires on `ApproximateNumberOfMessagesVisible >= 5` over 5 min → publishes to the `ppcrv-prod-etl-failures` SNS topic. The alarm-to-email path is only active if `alert_email` is set in `terraform.tfvars` **and** the operator confirmed the SNS email subscription via the emailed link.

## 10. Mapping Slice 3 outputs to ops

| Output | Use |
|---|---|
| `etl_bucket_name` | `s3://…/uploads/`, `/ref/`, `/parquet/`, `/athena-results/` paths + Athena result location |
| `etl_bucket_arn` | IAM scoping / grant audits |
| `athena_workgroup` | `--work-group` for `aws athena start-query-execution` |
| `glue_database_name` | `aws glue get-tables --database-name …` |
| `etl_task_definition_arn` | the RunTask target the Lambda invokes |
| `load_ref_task_definition_arn` | manual `aws ecs run-task` to refresh ref data |
| `etl_dlq_url` | `aws sqs receive-message --queue-url …` failure inspection |
| `etl_failure_topic_arn` | SNS the alarm + ETL task publish to |
| `lambda_trigger_name` | `aws logs tail /aws/lambda/<name>` |
| `efs_file_system_id` | shared Parquet volume (RW on ETL, read-only on API) |

```bash
terraform -chdir=infra/terraform output | grep -E 'etl_|athena|glue|load_ref|lambda_trigger|efs_'
```

---

## Rollback / cancel

- **Cancel a running ETL task:** `aws ecs stop-task --cluster ppcrv-prod --task <task-id> --profile ppcrv-prod --region ap-southeast-1` (the run is idempotent — re-uploading both keys after the lock TTL re-runs it clean-slate).
- **Roll back the ETL image:** set `etl_image_tag` back to the prior SHA in `terraform.tfvars` → `terraform apply` (the `ppcrv/etl` ECR repo keeps prior tags; lifecycle trims untagged + old). Neither the Lambda nor the bucket changes on an image-only roll-back.
- **Disable the trigger without removing ETL:** add an S3 bucket notification filter that never matches (or `aws lambda put-function-concurrency --reserved-concurrent-executions 0`) rather than `terraform destroy`-ing the module.

## Notes / gotchas

- `vendor/redis` MUST exist before `terraform plan`/`apply` (§0). The pip install is local-only; `vendor/` is gitignored.
- The ETL write mount (`/mnt/parquet`) is RW; the API read mount is **read-only** — they share the same EFS access point (posix 1001/1001). If the API fails to read Parquet, confirm the EFS mount targets are in the private subnets the API task runs in and the API task role's `elasticfilesystem:ClientMount+ClientRootAccess` grant is present.
- `results:version` is bumped by `seed-redis.ts` per successful run; `parse_history` gets a row with `etl_version = results:version`. The `ETL_VERSION` env passed to the ETL task is currently unused by `seed-redis.ts` (known carry-forward from S3.1) — it increments the Redis counter instead.
- The ETL task is `cpu=4096, memory=8192` (ARM64). If aggregation OOMs on a large dataset, bump `var`-less via direct module edit (S3.5 noted this is tunable without code change); 24M-row aggregation needs ~6GB per `USE.md`.