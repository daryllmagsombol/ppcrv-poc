# BARMM Dataset Deploy Runbook

> How to deploy the BARMM election dataset end-to-end so the cloud web app
> renders it exactly like the local dev flow. BARMM's `results.csv` uses
> `CANDIDATE_CODE` (not `CANDIDATE_NAME`), so the ETL resolves candidate names
> via a `candidates.csv` join, and the web results page needs its
> dataset-aware initial load.

**Audience:** operator with `ppcrv-prod` AWS profile + repo access.
**Region:** `ap-southeast-1`. **Account:** `023894313831`.
**Bucket:** `s3://ppcrv-etl-023894313831-ap-southeast-1`.

---

## Background — what changed (already in the codebase)

These code changes are committed and need **no** further edits; they just need
the three images rebuilt + the BARMM CSVs uploaded:

| Area | Files | Behavior |
|---|---|---|
| ETL schema detection | `apps/etl/src/etl/schema.py` | Detects `CANDIDATE_CODE` vs `CANDIDATE_NAME` |
| ETL join | `apps/etl/src/etl/aggregator.py`, `processor.py` | Joins `candidates.csv` on `CONTEST_CODE` + `CANDIDATE_CODE` (LPAD-normalised) → emits `candidate_name` |
| ETL cloud input | `apps/etl/scripts/run_etl_job.py` | Downloads `ref/candidates.csv` (`CANDIDATES_KEY`, default `ref/candidates.csv`) |
| API categories | `apps/api/src/modules/results/results.service.ts` | New `013/015/016/017/018` category labels |
| Web results page | `apps/web/src/app/results/components/selection-panel.tsx` | Dataset-aware initial load + new categories in the dropdown |

No Terraform change is required: `CANDIDATES_KEY` falls back to `ref/candidates.csv`,
and the ETL task role already has `s3:GetObject` on `ref/*`.

---

## Step 1 — Regenerate + commit `data/contest-names.json` (REQUIRED)

The API image bakes `data/contest-names.json` in at **build time**
(`apps/api/Dockerfile` `COPY data/contest-names.json`). The committed file still
holds the **national** codes — 37 of 38 BARMM contest codes are missing, so
BARMM contest names would render as raw 8-digit codes.

```bash
node apps/etl/scripts/generate-contest-names.mjs     # reads sample-csv/contest.csv → data/contest-names.json
git add data/contest-names.json && git commit -m "chore(data): BARMM contest names"
```

> This overwrites the national map (5645 entries) with the BARMM map (38 entries).
> Do this in the **same push** as any `apps/api/**` change so `build-and-push-api.yml`
> fires against the regenerated file. (A `data/contest-names.json`-only change does
> NOT match `apps/api/**` and would need a manual `workflow_dispatch`.)

---

## Step 2 — Deploy the three images

Path-scoped CI rebuilds + `terraform apply`s on push to `master`:

| Image | Trigger paths | Workflow |
|---|---|---|
| ETL | `apps/etl/**`, `apps/api/scripts/seed-redis.ts` | `build-and-push-etl.yml` |
| API | `apps/api/**` (incl. the `results.service.ts` change) | `build-and-push-api.yml` |
| Web | `apps/web/**` (incl. the `selection-panel.tsx` change) | `build-and-push-web.yml` |

The web image deploy is what makes BARMM render on page load (the old web build
still applies `national_only=true` and shows the empty state). Verify the API
image bake picked up the BARMM names:

```bash
aws ecr describe-images --repository-name ppcrv/prod-api --region ap-southeast-1 --profile ppcrv-prod \
  --query 'sort_by(imageDetails,&imagePushedAt)[-1].imageTags' --output text
```

---

## Step 3 — Upload the BARMM CSVs to S3 (overwrite the national files)

The bucket currently holds the **national** dataset. Every file below must be
overwritten with its BARMM counterpart — a leftover national file (especially
`ref/candidates.csv`) silently breaks the candidate join.

**Reference data (`ref/`):**

```bash
B=ppcrv-etl-023894313831-ap-southeast-1
aws s3 cp parties.csv     "s3://$B/ref/parties.csv"     --profile ppcrv-prod
aws s3 cp contest.csv     "s3://$B/ref/contest.csv"     --profile ppcrv-prod
aws s3 cp precincts.csv   "s3://$B/ref/precincts.csv"   --profile ppcrv-prod
aws s3 cp candidates.csv  "s3://$B/ref/candidates.csv"  --profile ppcrv-prod
aws s3 cp data/contest-names.json "s3://$B/ref/contest-names.json" --profile ppcrv-prod
```

**Election inputs (`uploads/`):**

```bash
aws s3 cp results.csv   "s3://$B/uploads/results.csv"   --profile ppcrv-prod
aws s3 cp precincts.csv "s3://$B/uploads/precincts.csv" --profile ppcrv-prod
```

Uploading `uploads/results.csv` + `uploads/precincts.csv` fires the
`ppcrv-prod-etl-trigger` Lambda → the ETL run (the `ref/candidates.csv` download
is part of that run).

### Sanity check — confirm the BARMM files actually landed (by size)

The BARMM files are dramatically smaller than national. Verify with
`aws s3 ls s3://$B/ref/ --profile ppcrv-prod`:

| File | National (old) | BARMM (expected) |
|---|---|---|
| `ref/candidates.csv` | 2,271,284 | **8,169** |
| `ref/contest.csv` | 333,671 | **4,838** |
| `ref/parties.csv` | 16,484 | **14,163** |
| `ref/precincts.csv` | 10,752,885 | **536,873** |
| `uploads/results.csv` | 2,195,933,272 | **20,167,404** |
| `uploads/precincts.csv` | 10,752,885 | **536,873** |
| `ref/contest-names.json` | 356,223 | ~few KB (38 entries) |

If `ref/candidates.csv` still shows ~2.2 MB, you uploaded the national file.

---

## Step 4 — Reload Aurora reference tables

Run the one-shot load-ref task (its command is `--from-s3 … --fresh` → drop + reload):

```bash
cd infra/terraform
SUBNETS_CSV=$(terraform output -raw private_subnet_ids_csv)
ETL_SG=$(terraform output -raw etl_sg_id)

aws ecs run-task \
  --cluster ppcrv-prod \
  --task-definition ppcrv-prod-load-ref \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$SUBNETS_CSV],securityGroups=[$ETL_SG],assignPublicIp=DISABLED}" \
  --profile ppcrv-prod --region ap-southeast-1

aws logs tail /ecs/ppcrv-prod-load-ref --follow --profile ppcrv-prod --region ap-southeast-1
```

---

## Step 5 — Watch the ETL run

```bash
aws logs tail /aws/lambda/ppcrv-prod-etl-trigger --follow --profile ppcrv-prod --region ap-southeast-1
aws logs tail /ecs/ppcrv-prod-etl --follow --profile ppcrv-prod --region ap-southeast-1
```

A successful run logs `=== ETL job SUCCESS ===` with 6 level rows and, in the
national level, ~147 candidate rows / 124,722 votes (BARMM) rather than the
national counts. If it fails with `NoSuchKey` on `ref/candidates.csv`, you
skipped Step 3.

---

## Step 6 — Verify end-to-end

```bash
# 1. Contest names resolve (no raw 8-digit codes) — via the API
curl -s "https://$CF_DOMAIN/api/contests" | head -c 800
#    expect name like "BARMM REGIONAL PARLIAMENTARY POLITICAL PARTY" (not "01295000")

# 2. National results load (the web page's initial fetch)
curl -s "https://$CF_DOMAIN/api/results?level=national" | head -c 800
#    expect contests[] with candidate names (not numeric codes)

# 3. Browser: https://$CF_DOMAIN/results → results table renders on page load
#    (no "No results found" empty state). The Type dropdown lists
#    "BARMM Party Rep", "BARMM Parliament", "BARMM Sectoral Rep", "BARMM District Rep".
```

---

## Gotchas / troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Empty state on page load ("No results found") | Web image not rebuilt (still `national_only=true`) | Rebuild/push `ppcrv/prod-web` + `terraform apply` |
| Candidate names show as 10-digit numbers | `ref/candidates.csv` is the national file, or missing | Upload BARMM `candidates.csv` to `ref/`, re-trigger ETL |
| Contest names show as raw 8-digit codes | API image baked the national `data/contest-names.json` | Regenerate + commit it, rebuild `ppcrv/prod-api` |
| ETL fails `NoSuchKey: ref/candidates.csv` | `candidates.csv` not in `ref/` | Upload it (Step 3) |
| ETL fails `ValueError: candidates.csv is required …` | Local run without `--candidates` | Cloud is unaffected (uses `ref/candidates.csv`); for local add `--candidates` |
| "BARMM Sectoral Rep / District Rep" missing from dropdown | Old web build | Rebuild/push `ppcrv/prod-web` |
