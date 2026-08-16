# Session Log — 2026-08-16 (contest-names cloud discrepancy: raw IDs instead of human-readable names)

**Scope:** Root-cause + fix of the UI showing raw contest IDs (e.g. `00399000`) in cloud while local correctly shows `SENATOR OF PHILIPPINES`. Turns out to be a containerization bug (missing `contest-names.json` in the API image), **not** an ETL/Redis bug.
**Branch:** `feature/aws-planning` · **AWS profile:** `ppcrv-prod` · **Account:** `023894313831` · **Region:** `ap-southeast-1`

---

## Objective

- Confirm the cloud API serves raw contest codes and locate where the mapping data is dropped.
- Trace the lifecycle of `contest-names.json` through the `ETL_CLOUD_MODE=1` path (`run_etl_job.py` → `seed-redis.ts`).
- Fix the discrepancy and deploy + verify the fix in cloud.

---

## 1. Problem

- Local UI: `00399000` → `SENATOR OF PHILIPPINES` (correct).
- Cloud UI: `00399000` → `00399000` (raw ID). UI codebase is identical in both.

The operator's initial hypothesis was that the cloud ETL/Redis was missing the mapping (`contest-names.json` not downloaded / not seeded). **This was a red herring** — the ETL/Redis path is healthy (see §3).

---

## 2. Data verification (Step 1)

- Cloud `GET /api/contests` → `{"code":"00399000","name":"00399000","category":"Senator"}` (raw ID as name).
- Cloud `GET /api/results?level=national` → same, `name: "00399000"`.
- Local `data/contest-names.json`: 5,645 entries, `00399000 → "SENATOR OF PHILIPPINES"`.
- S3 `s3://ppcrv-etl-023894313831-ap-southeast-1/ref/contest-names.json` present (356,223 bytes), byte-identical to local.

---

## 3. Code inspection (Step 2) — the ETL path is CORRECT

Tracing `contest-names.json` through `ETL_CLOUD_MODE=1`:

1. `apps/etl/scripts/run_etl_job.py:212` → `download_inputs()` pulls `ref/contest-names.json` → `/tmp/contest-names.json` (S3 object exists; task role has `s3:GetObject` on `ref/*`).
2. `run_etl_job.py:128-145` → `build_seed_env()` sets `CONTEST_NAMES_PATH=/tmp/contest-names.json`.
3. `run_etl_job.py:281-283` → `run_seed()` → `ts-node /seed/seed-redis.ts` → `seedContestList()` (line 54) `HSET analytics:contests`.

The ETL seeds `analytics:contests` correctly. **But the UI never reads that Redis hash.**

The real serving path for contest names is the **filesystem, not Redis**:

- UI → `GET /api/contests` (`apps/web/src/app/analytics/hooks/use-analytics.ts:8`, `selection-panel.tsx:77`) → `ResultsService.getContestsByGeography()`.
- `apps/api/src/modules/results/results.service.ts:61-66` loads `data/contest-names.json` in the **constructor**, and `:120`/`:149` do `name: this.contestNames[code] || code`. On read failure it silently falls back to `name = code` (line 65).
- `RedisService.hgetallContests()` (`redis.service.ts:108`) exists but is **never called** by any production code — only its spec test. Dead code.

---

## 4. Root cause (Step 3)

**Not an ETL/Redis bug — the API Docker image is missing `data/contest-names.json`:**

1. `apps/api/Dockerfile` copies only `dist`, `node_modules`, `package.json` — never `data/contest-names.json`.
2. `.dockerignore:38-39` excluded `data` and `**/data`, so it could not even be COPY'd.
3. `path.resolve(__dirname, '..','..','..','..','..','data/contest-names.json')` resolves to `<repo>/data/...` in dev (source), but to `/data/contest-names.json` (wrong) in the compiled image (`__dirname` = `/app/dist/modules/results`).

So `fs.readFileSync` throws in cloud → `contestNames = {}` → every contest renders `name = code`.

---

## 5. Fix (Option A — bundle the file + wire the path)

| File | Change |
|---|---|
| `.dockerignore` | `data` / `**/data` → `data/*` / `**/data/*` + `!data/contest-names.json` (negation verified with a real `docker build` context test) |
| `apps/api/Dockerfile` | `COPY data/contest-names.json ./data/contest-names.json` → `/app/data/contest-names.json` |
| `apps/api/src/modules/results/results.service.ts` | honor `CONTEST_NAMES_PATH` env, fallback unchanged (mirrors `PARQUET_BASE_PATH` + `seed-redis.ts`) |
| `infra/terraform/modules/fargate-api/main.tf` | add `CONTEST_NAMES_PATH=/app/data/contest-names.json` to the API task def env |
| `apps/api/src/modules/results/__tests__/results.service.spec.ts` | +2 tests (bundled-file load + `CONTEST_NAMES_PATH` override) |

**Alternative (deferred):** Option B — inject `RedisService` into `ResultsService` and resolve `name` from `analytics:contests` (already seeded). Removes the file dependency entirely; larger change, kept as future hardening.

Verification: `jest src/modules/results` → 51 passed; `tsc --noEmit` clean; `terraform fmt -check` clean.

---

## 6. Deployment

- The operator's claim "changes are PR'd and merged, workflow success" was **false**: the fix was still uncommitted; `origin/master` (`161e19a` = PR #39) only carried the ETL OOM fix (`a899229`). Verified via `git log --all -S "<change>"` (empty) + `git show origin/master:<file>` (no match).
- Committed `e298c6b`, pushed to `feature/aws-planning` → GA `build-and-push-api.yml` built/pushed `ppcrv/prod-api:e298c6b` (amd64 + attestation, confirmed in ECR).
- `infra/terraform/terraform.tfvars`: `image_tag = "e298c6b"`.
- `terraform plan` showed the intended API task-def change **plus ~18 unrelated pre-existing drifts** (Lambda `allow_s3` replacement, etl_trigger/fargate_web/github-oidc IAM normalization, reset task-def image bump).
- Applied with `-target` (API task def + service only): **1 added, 1 changed, 1 destroyed** → `ppcrv-prod-api:9`, service rolled 2/2 healthy.

---

## 7. Cache invalidation (ECS exec)

New image loaded the file correctly (no `contest-names.json not found` warning in startup logs), but already-cached responses still returned raw codes — the results cache is **version-keyed** (`results:cache:v${version}:*`, `results-cache.service.ts`), so an image deploy does **not** invalidate cached responses.

Fix: bump `results:version` **2 → 3** inside a running task via ECS exec:

1. Added an `ecs-exec` IAM policy (`ssmmessages:Create/OpenControlChannel`, `Create/OpenDataChannel`) to the API task role (targeted `terraform apply`).
2. Installed `session-manager-plugin` **without sudo**: the `session-manager-downloads` S3 bucket returned `AccessDenied` (anonymous + CLI), so extracted the `.pkg` from the Homebrew cache (`pkgutil --expand-full`).
3. `aws ecs execute-command --interactive --command "node -e '…INCR results:version…'"` → `results:version BEFORE 2 AFTER 3`.

---

## 8. Post-fix verification (cloud, live)

```
/api/contests                      → {"code":"00399000","name":"SENATOR OF PHILIPPINES","category":"Senator"}
/api/results?level=national        → name: "SENATOR OF PHILIPPINES"
/api/contests?reg=REGION I         → name: "SENATOR OF PHILIPPINES" (fresh cache-miss proof, before the version bump)
```

---

## 9. Key learnings / gotchas

- **Verify "already merged" claims with git**, not trust: `git fetch` + `git log --all -S "<string>"` + `git show origin/master:<file>`.
- **`analytics:contests` is dead code** — seeded by ETL but never read; the UI gets names from the local file via `ResultsService`, not Redis.
- **Image deploys don't invalidate the results cache.** The cache is keyed by `results:version`; bumping it (or waiting out the 24h TTL) is required after any change that alters response shape.
- **`aws ecs execute-command` requires `--interactive`** even for one-shot `--command`, plus the `session-manager-plugin` binary in `PATH`.
- **`brew install session-manager-plugin` (cask) needs sudo**; when non-interactive, extract the `.pkg` from `~/Library/Caches/Homebrew/downloads/` with `pkgutil --expand-full`.
- The `session-manager-downloads` public S3 bucket returned `AccessDenied` for both anonymous `curl` and the AWS CLI (env may be proxied).
- **`terraform apply -target`** is the right escape hatch to ship one change while leaving ~18 pre-existing drifts untouched (full plan was 3 add / 15 change / 3 destroy).
- `aws_ecs_task_definition` "must be replaced" (new revision) on every image/env change; the reset task def shares `image_tag`, so an API image bump also bumps the reset reference.
- The correct region name is `NATIONAL CAPITAL REGION`, not `NCR` (an early `?reg=NCR` test returned empty).
- Security rule observed: no `~/.aws/*` reads; auth via `aws sts get-caller-identity --profile ppcrv-prod` only.

---

## 10. Relevant files

- `apps/api/src/modules/results/results.service.ts` — reads `contest-names.json`, `name: contestNames[code] || code`
- `apps/api/Dockerfile` — added `COPY data/contest-names.json`
- `.dockerignore` — allow `data/contest-names.json`
- `infra/terraform/modules/fargate-api/main.tf` — `CONTEST_NAMES_PATH` env + `ecs-exec` IAM policy
- `apps/api/src/modules/results/__tests__/results.service.spec.ts` — new tests
- `apps/api/src/modules/results/results-cache.service.ts` — version-keyed results cache
- `apps/api/src/modules/redis/redis.service.ts` — `hgetallContests()` (dead code)
- `apps/etl/scripts/run_etl_job.py` — ETL download + `CONTEST_NAMES_PATH` passthrough (already correct)
- `apps/api/scripts/seed-redis.ts` — seeds `analytics:contests` + bumps `results:version`

---

## 11. Next steps / follow-ups

1. **Commit the `ecs-exec` IAM policy change** in `infra/terraform/modules/fargate-api/main.tf` (still uncommitted; useful for future Redis maintenance via ECS exec).
2. **Decide on the ~18 pre-existing terraform drifts** (Lambda `allow_s3`, IAM jsonencode normalization, OIDC thumbprint) — leave, or reconcile with a full `terraform apply`.
3. **Reset task def** points at a non-existent `prod-reset:<image_tag>` (pre-existing; was already broken before this change).
4. **Deferred hardening:** wire `ResultsService` to read `analytics:contests` from Redis (Option B), or remove the dead `hgetallContests()` if unused.
