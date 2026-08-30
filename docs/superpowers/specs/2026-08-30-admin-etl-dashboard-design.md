# Design: Admin ETL Dashboard

Date: 2026-08-30
Status: Approved (pending implementation plan)
Author: opencode session with E. Ardales

## 1. Problem

ETL operations (uploading official-results CSVs, refreshing Aurora ref tables, running the
aggregate+seed pipeline) currently require direct AWS access: an operator uploads files to
`s3://<etl-bucket>/uploads/` and the S3 event auto-fires the ETL, or runs the one-shot
`load-ref` Fargate task manually. We want an in-app, admin-only page that makes these
operations self-service, with upload progress and run-status feedback, and removes the
automatic S3 trigger so runs are explicitly controlled by an admin.

Verified live state (ap-southeast-1, account 023894313831, 2026-08-30):

- ETL bucket `ppcrv-etl-023894313831-ap-southeast-1` — `uploads/` holds results.csv (~20 MB)
  + precincts.csv; `ref/` holds parties/contest/precincts/candidates/results CSVs +
  contest-names.json.
- S3 notification on `uploads/*.csv` → Lambda `ppcrv-prod-etl-trigger` is ACTIVE (any new
  upload of both files auto-runs the ETL).
- ECS cluster `ppcrv-prod`; task defs `ppcrv-prod-etl:18`, `ppcrv-prod-load-ref:15`.
- Aurora PostgreSQL cluster `ppcrv-prod` (aurora-postgresql) — "Aurora" in the requirement
  refers to this; ref tables and `parse_history` live here.

## 2. Decisions (from brainstorming dialogue)

1. **Trigger mechanism — Option 1 (chosen):** remove the S3→Lambda notification; extend the
   existing trigger Lambda with a manual-invoke mode; the API calls
   `lambda:InvokeFunction`. Keeps Redis dedup-lock, job audit, SNS failure notification, and
   the existing RunTask wiring. Rejected: API doing `ecs:RunTask` directly (wider API task
   role, re-implements lock/audit); keeping the auto-trigger (violates the requirement).
2. **Aggregate upload fields:** `results.csv` + `precincts.csv` required; `candidates.csv`
   optional (needed only for BARMM-format results; run fails fast with a clear error if the
   BARMM header is detected without it). `contest-names.json` is NOT an upload field — it is
   auto-generated from the uploaded `ref/contest.csv`.
3. **Run status feedback — Option 1 (chosen) + phase stepper:** `GET /api/etl/status` polled
   ~every 10 s; phase info comes from a Redis hash the ETL orchestrator writes per phase
   (`download → aggregate → sync_s3 → publish_efs → seed_redis → done/failed`); ref-load
   shows `running → succeeded/failed` from ECS task state. UI renders a phase stepper with a
   live progress bar / loading animation.
4. **Local guardrails (defense in depth):** `ETL_ACTIONS_ENABLED` env var — default `false`
   locally, `true` only via Terraform in prod. When `false`, all `POST /api/etl/*` return
   403 with a clear message; `GET /api/etl/capabilities` drives the UI to show an amber
   "local mode" banner and render upload/run buttons disabled. UI state comes from the API
   capabilities response, never a duplicated web env var.
5. **Full end-to-end testing happens after deployment** (user decision). Test data for
   development checks: `/sample-csv`.

## 3. Architecture

```
Browser (/etl-dashboard, ADMIN only)
   │  fetch (cookie JWT, credentials:'include')
   ▼
apps/api — new `etl` module (all routes @Roles(ADMIN))
   │  ├─ POST /api/etl/upload-url     → presigned S3 PUT (browser uploads direct to S3)
   │  ├─ POST /api/etl/run            → lambda:InvokeFunction (manual mode)
   │  ├─ GET  /api/etl/status         → Redis phase hash + ECS task state
   │  ├─ GET  /api/etl/capabilities   → { uploadsEnabled, runsEnabled }
   │  └─ GET  /api/parse-history      → existing service; now ADMIN-only
   ▼
Lambda ppcrv-prod-etl-trigger (manual mode: job_type = "aggregate" | "ref_load")
   ▼
ECS Fargate: ppcrv-prod-etl / ppcrv-prod-load-ref (task definitions unchanged)
```

The browser never holds AWS credentials: the API mints short-lived (~15 min) presigned PUT
URLs, so the 20 MB results.csv uploads browser→S3 directly with real `onprogress` events.

## 4. API design (apps/api)

### New module `src/modules/etl/`

Env: `ETL_S3_BUCKET` (bucket name; Terraform-provided in prod),
`ETL_TRIGGER_LAMBDA_NAME` (= `ppcrv-prod-etl-trigger`), `ETL_ACTIONS_ENABLED`
(default `false`), `ECS_CLUSTER` (for DescribeTasks).

| Endpoint | Auth | Body / Query | Response | Notes |
|---|---|---|---|---|
| `GET /api/etl/capabilities` | ADMIN | — | `{ uploadsEnabled, runsEnabled }` | derived from `ETL_ACTIONS_ENABLED` |
| `POST /api/etl/upload-url` | ADMIN | `{ file: 'results'\|'precincts'\|'candidates'\|'parties'\|'contest', target: 'uploads'\|'ref' }` | `{ url, key, expiresIn }` | **server-side whitelist** maps (file,target)→exact S3 key (see §5); 403 when `ETL_ACTIONS_ENABLED=false`; rejects combos not in the whitelist |
| `POST /api/etl/run` | ADMIN | `{ jobType: 'aggregate'\|'ref_load' }` | `{ jobId, taskArn }` | invokes Lambda with `{ job_type, ... }`; 403 in local mode; surfaces Lambda error as 502 |
| `GET /api/etl/status` | ADMIN | `?jobId=` (optional) | `{ jobId, jobType, phase, phaseHistory[], ecsState, exitCode, updatedAt }` or 404 | without `jobId` returns the latest manual job (Redis `etl:jobs` list head) |
| `GET /api/parse-history` | ADMIN | `?limit=` | `ParseRecord[]` | existing `parse-history` module (not the new module); `@Public()` → `@Roles(ADMIN)` |

Implementation notes:

- AWS SDK: add `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (PutObjectCommand
  presigned with `getSignedUrl`). Lambda invoke via `@aws-sdk/client-lambda`. ECS status via
  `@aws-sdk/client-ecs` (DescribeTasks on cluster; needs `DescribeTaskDefinition=false`).
- Keep codebase convention: no shared types package — web re-declares response interfaces.
- The etl module follows the existing pattern: its own `pg.Pool` is NOT needed (parse-history
  service already exists); it composes `ParseHistoryService` if needed for the page.
- Unit tests (mock-based, per AGENTS.md): `__tests__/etl.service.spec.ts` mocking the AWS
  SDK modules; `etl.controller.spec.ts` with `Test.createTestingModule` + `useValue`.
  Local-mode 403s are asserted in both.

## 5. S3 key whitelist

| file | target | key |
|---|---|---|
| results | uploads | `uploads/results.csv` |
| precincts | uploads | `uploads/precincts.csv` |
| results | ref | `ref/results.csv` |
| precincts | ref | `ref/precincts.csv` |
| candidates | ref | `ref/candidates.csv` |
| parties | ref | `ref/parties.csv` |
| contest | ref | `ref/contest.csv` |

Any other combination → 400. Because the server picks the key from this whitelist, an admin
can never presign an arbitrary key. Bucket has SSE-KMS + versioning + 30-day expiry on
`uploads/` (existing, unchanged). API task role gains `s3:PutObject` on `uploads/*` and
`ref/*` (required for SigV4 presigning to succeed at PUT time).

Note: the aggregate section's optional `candidates.csv` uploads to **`ref/candidates.csv`**
(not `uploads/`) because the cloud aggregate job already consumes candidates from
`ref/candidates.csv` by default (`run_etl_job.py:38,57` `DEFAULT_CANDIDATES_KEY`) — no
Lambda/env change is needed to feed it. It is the same key the ref-load section uploads to;
the two sections share the destination but remain independent upload flows.

## 6. Lambda changes (apps/etl/lambda/index.py)

Manual invocation is detected by `event.get("job_type")` (S3 events carry `Records` instead):

```json
{ "job_type": "aggregate" }          // RunTask ppcrv-prod-etl, RESULTS_KEY=uploads/results.csv,
                                     // PRECINCTS_KEY=uploads/precincts.csv (same as today)
{ "job_type": "ref_load" }           // RunTask ppcrv-prod-load-ref
```

- Redis `SETNX` dedup lock is reused for BOTH types (separate lock keys
  `etl:trigger:lock:aggregate` / `etl:trigger:lock:ref_load`, TTL 300 s) — a double-click
  cannot spawn two tasks of the same type.
- Audit record (`LPUSH etl:jobs`) extended with `job_type` and initial `status: "RUNNING"`.
- On RunTask success the Lambda writes the job record; failures keep the existing best-effort
  SNS publish.
- Terraform (`infra/terraform/modules/etl-trigger/main.tf`): delete
  `aws_s3_bucket_notification` + `aws_lambda_permission.allow_s3`; add the load-ref task-def
  ARN and its exec/task roles to the `ecs_run_task` policy (new variables wired from root).

## 7. ETL orchestrator changes (apps/etl/scripts/run_etl_job.py)

- New tiny helper `_report_phase(phase, detail="")` writing the Redis hash
  `etl:job:<JOB_ID>` — fields: `job_type`, `phase` (current), `detail`, `updated_at`, and a
  `history` JSON array appended per transition (the API's `phaseHistory` comes from this) —
  24 h TTL. Called at each phase transition:
  `download → aggregate → sync_s3 → publish_efs → seed_redis → done`; exception path writes
  `phase=failed, detail=<error>` (best-effort — Redis failure must not break the pipeline;
  wrapped in try/except like the existing audit writes).
- **Contest names auto-generation:** `run_etl_job.py` additionally downloads
  `ref/contest.csv` and regenerates `/tmp/contest-names.json` from it (simple
  `CONTEST_CODE → CONTEST_NAME` dict, same output as
  `apps/etl/scripts/generate-contest-names.mjs`) instead of downloading
  `ref/contest-names.json`. This removes the manual step of uploading contest-names.json
  (decision §2.2); the `.mjs` script stays untouched for local-dev parity.
- On uncaught failure, additionally insert a `parse_history` row with
  `status='FAILED'`, `error_message` (truncated to fit TEXT column — no truncation needed,
  TEXT), `filename='uploads/results.csv'` via the existing PG connection. Today failures only
  reach SNS, so the dashboard history would never show them.
- `load_ref_data.py` itself is NOT modified (ref-load is short; status comes from ECS).
- Unit tests: extend pytest suite with mocked redis/boto3 to assert phase writes and the
  FAILED insert path.

## 8. Web page — /etl-dashboard (apps/web)

Route: `src/app/(main)/etl-dashboard/page.tsx` (`'use client'`), following the
`user-management/page.tsx` conventions: design tokens only (no hex), hand-rolled controlled
forms with `<label htmlFor>` + `useId()`, `mx-auto max-w-7xl px-4 py-8` container,
`role="alert"` errors, `Readonly<{}>` prop types, kebab-case component files.

Layout: three stacked cards (mobile-first; cards are full-width on small screens, table
scrolls horizontally on overflow).

### Card 1 — Parse History (monitoring)

- Table columns: filename, sha256 (truncated, click-to-copy full hash), csv_row_count,
  parsed_at (formatted local datetime), status badge (`SUCCESS` green / `FAILED` red),
  "View error details" button (FAILED rows only) → modal with full `error_message`
  (keeps long errors out of the table). Modal: dialog element, close on backdrop/Escape.
- Fetches `GET /api/parse-history`; manual Refresh button; auto-refresh every 30 s while any
  job is running (§ Card 3 state), otherwise on demand.

### Card 2 — Ref data upload → run ref load

- Five dedicated file inputs (parties.csv, contest.csv, precincts.csv, candidates.csv,
  results.csv), each showing selected file name/size after choosing.
- "Upload to S3" button enabled only when all 5 files chosen (per requirement).
- Upload: sequential presign (`POST /api/etl/upload-url` target=`ref`) then `PUT` via XHR for
  `onprogress` — per-file progress bar + overall indicator; explicit "completed" state.
- On all uploads complete: "Run ref data load" button enables → `POST /api/etl/run`
  (`ref_load`) → status area shows running indicator, polling `GET /api/etl/status` every
  10 s → `succeeded`/`failed` badge.

### Card 3 — Aggregate & seed upload → run aggregate

- Fields: results.csv (required), precincts.csv (required), candidates.csv (optional, hint:
  "required for BARMM-format results").
- Same upload pattern (target=`uploads`); "Run aggregate & seed" enables only after all
  required uploads complete.
- Run → **phase stepper** (Download → Aggregate → Publish → Seed, derived from
  `phaseHistory`) with animated current-phase indicator and overall progress bar; failed
  phase shown in red with error detail; completion swaps stepper for a success badge and
  triggers the parse-history refresh.

### Local-mode UI (guardrail §2.4)

On mount the page fetches `GET /api/etl/capabilities`. If `runsEnabled=false`: amber banner
"Local mode — uploads and runs are disabled. Deploy to cloud for full testing."; upload and
run buttons render disabled with tooltip. Read-only views (history table, modal) stay live.

### Middleware (src/middleware.ts)

- Add `/etl-dashboard` to `PROTECTED` and to the admin-gate branch (volunteers →
  `/validate`). Admins may access it; note admins are currently redirected AWAY from
  `/validate|/compare|/qr-scanner` to `/user-management` — unchanged. Admin login role-home
  stays `/user-management` (out of scope to change).

### API client

- `src/lib/api.ts` gains `getEtlCapabilities`, `getEtlUploadUrl`, `runEtlJob`, `getEtlStatus`,
  `getParseHistory` using the existing `apiJson()` (401 → /login redirect behavior comes
  free). Response interfaces declared here; kept in sync with API DTOs (codebase convention).

## 9. Terraform / IAM changes

| Module | Change |
|---|---|
| `etl-trigger` | remove `aws_s3_bucket_notification` + `aws_lambda_permission.allow_s3`; `ecs_run_task` policy extended with load-ref task-def ARN + load-ref exec/task role ARNs (new variables) |
| `fargate-api` | API **task role** inline policy additions: `s3:PutObject` on `arn:...:s3:::<etl-bucket>/uploads/*` and `/ref/*`; `lambda:InvokeFunction` on the trigger Lambda ARN; `ecs:DescribeTasks` scoped to the cluster ARN |
| root wiring | pass etl bucket name, trigger lambda name/ARN, cluster ARN, load-ref task-def + role ARNs into `fargate-api` |

`ETL_ACTIONS_ENABLED=true` is set in the prod API task definition environment by Terraform
(local `.env.example` documents the default `false`).

## 10. Error handling

- Presign/run/status AWS failures → 502 with generic message + Logger.warn (no raw AWS
  error strings to client).
- Lambda invoke failure (function error) → 502; page shows "Failed to start run" state, run
  button re-enabled.
- Upload PUT failure mid-flight → per-file progress bar goes red, retry re-presigns.
- `GET /api/etl/status` 404 (no jobs yet) → page shows "No runs triggered yet".
- Local-mode 403 responses are surfaced in the UI banner (capabilities), so a 403 on upload
  URL is an unexpected state → shown as error.

## 11. Testing & verification

- API: mock-based jest unit tests (mock `@aws-sdk/*`, no real AWS) — key whitelist,
  local-mode 403s, presign call shape, run payload shape, status parsing; controller spec
  with `useValue` mocks. `GET /api/parse-history` admin-gate spec update.
- ETL: pytest with mocked redis/boto3 — manual-mode handler branches, lock keys per job
  type, phase-write helper, FAILED parse_history insert.
- Web: no test framework (excluded from Sonar coverage per AGENTS.md) — verification is
  manual in the deployed environment (user decision §2.5).
- Full end-to-end (real upload → run → phase stepper → parse_history row) happens at
  deployment; data from `/sample-csv`.

## 12. Out of scope

- Changing the admin login role-home or the volunteer-tools redirect behavior.
- `apps/etl` aggregation logic, Parquet publishing, or seed-redis content (only phase
  reporting + FAILED history insert are added).
- Log streaming (CloudWatch) in the UI.
- Editing ref tables row-by-row (ref updates happen via CSV upload + ref-load run, per the
  requirement "update ref_tables in Aurora" = re-run the loader).
