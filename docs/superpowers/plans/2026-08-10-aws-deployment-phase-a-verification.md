# Phase A Verification — Engineer Sign-off Checklist

**Companion to:** `2026-08-10-aws-deployment-phase-a.md`
**Purpose:** Verification gate before declaring Phase A "done" and proceeding to Phase A.2. The agentic checks in plan section 2.17 cover commands and API verification; this checklist covers console, browser, and operational verification that benefits from engineer review.

**Gate rule:** Do not proceed to Phase A.2 until every item in Sections A–G passes and Section H (recommended) has been reviewed.

**Context:** Production-only stack (no staging), 3-month lifetime, `ap-southeast-1`, `<PPCRV_ACCOUNT_ID>`.

---

## A. Security & Access Boundaries (verify in AWS Console)

- [ ] In **VPC → Subnets**, the API Fargate subnets are tagged/named as **private** (no route to IGW) and show no public IP auto-assignment. Confirms the API task is not internet-reachable directly.
- [ ] In **EC2 → Security Groups**, every rule matches the Phase A design — no `0.0.0.0/0` on Aurora (5432) or Redis (6379). The only public ingress is port 80 (and later 443) on the ALB SG. No SG accidentally allows admin ports (22, 3389) from anywhere.
- [ ] In **RDS → Databases**, the Aurora cluster shows:
  - [ ] `Deletion protection = Enabled`
  - [ ] `Storage encryption = Enabled`
  - [ ] `Backup retention = 7 days`
  - [ ] No public accessibility on the cluster endpoint (not resolvable from the internet)
- [ ] In **ElastiCache → Redis → Security group**, the `cache.t3.small` cluster is in a private subnet group and its SG allows 6379 only from the API SG.**Note (exec-time amendment):** Redis is provisioned as a single-node `aws_elasticache_replication_group` (`num_node_groups=1`, `replicas_per_node_group=0`, `automatic_failover_enabled=false`) rather than `aws_elasticache_cluster`, because `at_rest_encryption_enabled` is only supported on the replication-group resource. Phase A cost target (~$15/mo, single node) is preserved.
- [ ] In **IAM → Roles**, the Fargate **task role** has no AWS managed policies granting AWS API access beyond `logs:CreateLogStream/PutLogEvents` (the running app has no business talking to AWS APIs at runtime)
- [ ] In **IAM → Roles**, the **reset task** role is a SEPARATE role from the API task role, scoped ONLY to `rds:CreateDBClusterSnapshot` on the cluster ARN + `cluster-snapshot:ppcrv-reset-*` resource. The reset task has TWO roles (exec-time amendment — standard ECS pattern):
  - `ppcrv-prod-reset-exec` — the **execution** role: attaches `AmazonECSTaskExecutionRolePolicy` (so Fargate can pull the ECR image + write CloudWatch logs) + inline policy for `ssm:GetParameters` on `/ppcrv/prod/*` + `kms:Decrypt` on the secrets CMK (so ECS can inject the `secrets` block at task start). This role is NOT the running app's role.
  - `ppcrv-prod-reset` — the **task** (runtime) role the container's AWS SDK calls use: scoped ONLY to `rds:CreateDBClusterSnapshot` on the cluster + `cluster-snapshot:ppcrv-reset-*`. Explicitly NOT granted to the running API role, so a compromised API cannot self-wipe. Confirm this role has NO `AmazonECSTaskExecutionRolePolicy` and NO `ssm:*` permissions (those are on `reset-exec`).
- [ ] In **Systems Manager → Parameter Store**, all 5 `/ppcrv/prod/*` params show `Type = SecureString` and a KMS key ID (not plaintext)
- [ ] Confirm `/ppcrv/prod/pg-password` and `/ppcrv/prod/aurora-master-password` hold the **same value** (exec-time amendment: the API connects as Aurora master user `ppcrv_admin`, so `PGPASSWORD` == master password). They are two distinct SSM params (for the verification checklist's 5-param count) but share one underlying value
- [ ] In **KMS → Customer managed keys**, the `ppcrv-prod-secrets-cmk` shows `Key rotation = Enabled`

---

## B. Network & Reachability (verify from inside the VPC and from your laptop)

**Prerequisites (one-time, ~5 min):**

```bash
aws --version        # AWS CLI v2 (already installed during Phase 0)
curl --version       # built into macOS
nc -h 2>&1 | head -1 # netcat — built into macOS (used for the Redis reachability test)
psql --version       # PostgreSQL client — only needed for the Aurora "not reachable" test
```

If `psql` is missing: `brew install libpq` then `brew link --force libpq` (or `brew install postgresql@16`). It's only used to prove you *cannot* connect — not strictly required, but makes the test unambiguous.

> Every AWS command below uses `--profile ppcrv-prod --region ap-southeast-1`. The AWS account is `023894313831`. All endpoint values are from `terraform output` (run `cd infra/terraform && terraform output` if values below ever need re-resolving).

**Live endpoint values:**

| Resource | Endpoint | Port |
|---|---|---|
| ALB (public — the only entry point) | `ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com` | 80 |
| Aurora cluster (private) | `ppcrv-prod.cluster-cp4o48e0ksfz.ap-southeast-1.rds.amazonaws.com` | 5432 |
| Redis (private) | `ppcrv-prod-redis.jad77z.ng.0001.apse1.cache.amazonaws.com` | 6379 |
| ECS cluster / service | `ppcrv-prod` / `ppcrv-prod-api` | — |
| CloudWatch log group | `/ecs/ppcrv-prod-api` | — |

---

### B1 — From a running API task, confirm the API can resolve the Aurora endpoint and the Redis endpoint and connect on the right ports

**Recommended approach: read the boot logs** (works now; simplest proof). When the API task boots, it connects to Aurora (Postgres) and Redis. If it connected, it logged these exact lines. Run:

```bash
aws logs filter-log-events \
  --log-group-name /ecs/ppcrv-prod-api \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'events[].message' --output text \
  | grep -E "Seeded|parse_history table ready|Redis available|successfully started"
```

[ ] From a running API task (see approach below), confirm the API can **resolve** the Aurora endpoint and the Redis endpoint and **connect** on the right ports

Look for these 3 evidence lines (each proves a connection succeeded at boot):

| Log line | What it proves |
|---|---|
| `[UsersService] Seeded default admin user.` | **Aurora/Postgres reachable + writable** (onModuleInit wrote the admin row) |
| `[ParseHistoryService] parse_history table ready` | **Aurora/Postgres reachable** (CREATE TABLE IF NOT EXISTS succeeded) |
| `[AnalyticsService] Redis available — serving analytics from Redis` | **Redis reachable** on port 6379 (heathcheck succeeded and Redis responded) |

If you see all three → **B1 PASS**. If instead you see `Redis connection error: getaddrinfo ENOTFOUND` or a Postgres `ECONNREFUSED`/`Connection terminated` → the security group or subnet route is wrong → stop and report (do NOT check the box).

> **⚠️ `aws ecs execute-command` path does NOT work right now.** The checklist's original phrasing mentions it as an alternative, but the current API task's IAM role (`ppcrv-prod-api-task`) only has `logs:CreateLogStream/PutLogEvents` — it lacks the `ssmmessages:*` permissions that ECS exec needs to open a Session Manager channel. If you try it, you'll get an `AccessDeniedException` / "SessionManagerPlugin not found" error → that's an IAM gap, not your mistake. The log-based proof above is sufficient for Phase A. (If in-container shell access is wanted later, the fix is to add an inline policy to `ppcrv-prod-api-task` granting `ssmmessages:CreateControlChannel`, `CreateDataChannel`, `OpenControlChannel`, `OpenDataChannel` — then re-apply. Out of scope for Phase A verification.)

---

### B2 — From the same exec session, confirm egress to ECR + SSM works

**Already proven by B1 — no extra AWS call needed.** If the tasks are running *and* healthy, the Fargate agent already:

1. **Pulled the image from ECR** (requires egress + `ecr:GetAuthorizationToken`/`ecr:BatchGetImage` — granted by the execution role `ppcrv-prod-api-exec`), and
2. **Injected the SSM secrets** at task start (requires `ssm:GetParameters` + `kms:Decrypt` — granted by the execution role's inline `ssm-read` policy).

[ ] From the same exec session, confirm **egress to ECR + SSM works** (the task pulled its image + secrets at startup — if it's running, this is already proven)

Confirm the tasks are RUNNING + HEALTHY (this is the evidence you record for B2):

```bash
aws ecs list-tasks --cluster ppcrv-prod --service-name ppcrv-prod-api \
  --desired-status RUNNING --profile ppcrv-prod --region ap-southeast-1 \
  --query 'taskArns' --output text
```

Copy one task ARN, then:

```bash
aws ecs describe-tasks --cluster ppcrv-prod \
  --tasks <paste-task-arn> \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'tasks[0].{status:lastStatus,health:healthStatus,container:containers[0].lastStatus}'
```

**Expected:** `{"status": "RUNNING", "health": "HEALTHY", "container": "RUNNING"}`. That's your B2 evidence — running tasks = image pulled + secrets injected.

---

### B3 — From your laptop, confirm the Aurora + Redis endpoints are NOT reachable

This is the *negative* test — you must **fail** to connect. The endpoints are in private subnets; from outside the VPC they either fail to resolve, or resolve to a private `10.x` IP and then **hang/timeout**. They must **never** reach a login prompt or succeed a connect probe.

[ ] From **your laptop**, confirm the Aurora + Redis endpoints are **NOT reachable**: `psql -h <aurora-endpoint> -U ppcrv_admin` should hang/timeout (SG blocks it). If it connects from outside the VPC, the SG is wrong.

**Aurora (Postgres, port 5432):**

```bash
PGCONNECT_TIMEOUT=8 psql \
  -h ppcrv-prod.cluster-cp4o48e0ksfz.ap-southeast-1.rds.amazonaws.com \
  -U ppcrv_admin -d ppcrv
```

- **PASS (expected):** an error like `connection timeout expired`, `could not translate host name`, or it hangs ~8 seconds then exits.
- **FAIL (stop and report):** you see `Password for user ppcrv_admin:` — that means the Aurora security group is wrongly open to the internet.

**Redis (port 6379):**

```bash
nc -vz -G 8 ppcrv-prod-redis.jad77z.ng.0001.apse1.cache.amazonaws.com 6379
```

- **PASS (expected):** `Operation timed out` / `Connection refused` / no `succeeded`.
- **FAIL (stop and report):** you see `Connection to ... 6379 port [tcp/*] succeeded!` — the Redis SG is wrongly open.

> If your laptop's `nc` doesn't support `-G`, use `nc -vz <host> 6379` and press `Ctrl-C` after ~10 seconds of hanging — a hang = PASS.

---

### B4 — From your laptop, confirm the ALB DNS IS reachable on HTTP 80 (the only public entry point)

[ ] From your laptop, confirm the **ALB DNS** IS reachable on HTTP 80 (curl works) and returns the API health — the only public entry point

```bash
curl -i --max-time 10 http://ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com/healthz
```

- **PASS (expected):**
  ```
  HTTP/1.1 200 OK
  ...
  {"status":"ok"}
  ```
- **FAIL:** any non-200, a timeout, or a 503 (the latter would mean no healthy targets registered — re-check B1).

That's the *only* public thing that should respond. The negative twin of this test is B3 — Aurora and Redis must NOT respond the same way from your laptop.

---

**Quick reference — what each B check proves:**

- **B1** = grep the API logs for `Seeded` (Aurora reach + write) + `Redis available` (Redis) → all present = PASS
- **B2** = `describe-tasks` shows `RUNNING` + `HEALTHY` = PASS (image pulled from ECR + SSM secrets injected)
- **B3** = `psql` and `nc` against Aurora/Redis must **time out / refuse**, never connect = PASS
- **B4** = `curl /healthz` on the ALB returns `200 {"status":"ok"}` = PASS

---

## C. Application Behavior (verify in browser + API client)

**Automated smoke test (recommended first):** run `bash infra/terraform/scripts/smoke-test.sh` from `infra/terraform/`. It pulls the ALB DNS from `terraform output`, the admin credentials from SSM, polls `/healthz` until the API is up (or `SMOKE_TIMEOUT`, default 300s), then runs checks #1–#5 below automatically and prints a PASS/FAIL summary. Use the manual steps below only to inspect individual responses (e.g., decode the JWT at jwt.io) or to verify in a browser.

**Context for the junior engineer:** Only the **API** is deployed in Phase A — the Next.js **web frontend is NOT deployed** (its Dockerfile exists but no image was pushed and no service runs it). So the original "`/user-management` browser" item is replaced below by the equivalent API calls (`GET /api/users`, `GET /api/auth/me`). The login response contract is **`201 Created`** (NestJS POST default) with `Set-Cookie: pprcv_token=...`; the cookie name is literally **`pprcv_token`**, **r-before-c**, matching `apps/api/src/modules/auth/auth.types.ts:50` — NOT `ppcrv_token` and NOT `jwt=`.

**Prerequisites (one-time):** `aws --version`, `curl --version`. Every AWS command below uses `--profile ppcrv-prod --region ap-southeast-1`. Live ALB DNS: `ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com`.

**Live endpoint values:**

| Resource | Value |
|---|---|
| ALB (public, the only entry point) | `http://ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com` |
| Admin username (SSM) | `/ppcrv/prod/default-admin-user` |
| Admin password (SSM) | `/ppcrv/prod/default-admin-password` |
| ALB access-logs bucket | `ppcrv-alb-logs-023894313831-ap-southeast-1` (prefix `ppcrv-prod`) — **now enabled** |

**Resolve credentials once (paste into your shell):**

```bash
ALB=http://ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com
ADMIN_USER=$(aws ssm get-parameter --name /ppcrv/prod/default-admin-user --with-decryption --query Parameter.Value --output text --profile ppcrv-prod --region ap-southeast-1)
ADMIN_PASS=$(aws ssm get-parameter --name /ppcrv/prod/default-admin-password --with-decryption --query Parameter.Value --output text --profile ppcrv-prod --region ap-southeast-1)
echo "admin user = $ADMIN_USER"   # password kept in $ADMIN_PASS, not echoed
```

---

### C1 — `/healthz` returns 200

```bash
curl -i --max-time 10 $ALB/healthz
```

[ ] Open `http://<ALB-DNS>/healthz` in a browser → see a 200 / "ok" response

**PASS:** `HTTP/1.1 200 OK` + `{"status":"ok"}`. **FAIL:** non-200 / timeout / `503` (503 = no healthy targets → go back to Section B1).

In a browser, open `http://ppcrv-prod-alb-581543108.ap-southeast-1.elb.amazonaws.com/healthz` → you see `{"status":"ok"}`.

---

### C2 — Login with SSM admin credentials → 201 + cookie + JWT role ADMIN

```bash
curl -i --max-time 15 -X POST $ALB/api/auth/login \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}"
```

[ ] `POST http://<ALB-DNS>/api/auth/login` with admin username + SSM password:

**PASS (all three):**
1. `HTTP/1.1 201 Created` (NestJS POST default; `200` also acceptable)
2. `Set-Cookie: pprcv_token=eyJ...` **and** `Set-Cookie: pprcv_session=...` — cookie name `pprcv_token`, **r-before-c** (NOT `ppcrv_token`, NOT `jwt=`)
3. Body `{"user":{...,"role":"ADMIN",...}}` — no `password_hash` field anywhere

**Extract the token for the next steps** (the cookie carries `Secure`, and the Phase A ALB is HTTP-only, so curl's cookie jar won't auto-store it — extract + send `Cookie:` manually):

```bash
TOKEN=$(curl -s -i -X POST $ALB/api/auth/login -H "Content-Type: application/json" \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}" \
  | perl -nle 'print $1 if /pprcv_token=([A-Za-z0-9_.-]+)/' | head -1)
echo "${TOKEN:0:20}"   # sanity check: looks like eyJ...
```

  - [ ] Returns `201 Created` with `Set-Cookie: pprcv_token=...` header

**Decode the JWT** — paste `$TOKEN` at [jwt.io](https://jwt.io) (or `echo "$TOKEN" | cut -d. -f2` and base64-decode). Verify the payload shows:

  - [ ] The JWT decodes (paste the `ppcrv_token` value at jwt.io) and shows `role: ADMIN`

```
"role": "ADMIN"      # and "exp" is in the future
```

---

### C3 — Authenticated call returns data (not 401)

```bash
curl -i --max-time 10 -H "Cookie: pprcv_token=$TOKEN" $ALB/api/users
curl -s --max-time 10 -H "Cookie: pprcv_token=$TOKEN" $ALB/api/auth/me
```

  - [ ] A subsequent authenticated GET (e.g., `/api/users`) with the `Cookie: pprcv_token=<jwt>` header returns data, not 401

**PASS:** `/api/users` → `200` + JSON array (contains at least the seeded admin); `/api/auth/me` → `200` + the admin's `{id, username, email, role:"ADMIN", ...}` object.

**Negative twin** (must fail — proves the JWT guard is active):

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 $ALB/api/users
# expect 401
```

**Note:** the original "`/user-management` browser" item is replaced by these API calls — the web frontend is not deployed in Phase A.

---

### C4 — Wrong password → 401 (auth actually checks the password)

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 -X POST $ALB/api/auth/login \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"definitely-wrong-password\"}"
```

[ ] A **deliberate wrong password** returns 401 (confirms auth actually checks the password)

**PASS:** `401`. **FAIL (stop + report):** a 2xx would mean auth is broken.

---

### C5 — `ChangeMeNow!2026` must fail (proves SSM seeding, not `.env.example`)

```bash
curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 -X POST $ALB/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"ChangeMeNow!2026"}'
```

[ ] Confirm the **default admin account was seeded from SSM, not from the `ChangeMeNow!2026` literal**:

**PASS:** `401`. This proves the environment override worked and the `.env.example` default was NOT used.

- [ ] Login with the SSM password → succeeds (done in C2)
- [ ] Login with `ChangeMeNow!2026` → fails (proves the env override worked and the `.env.example` default was NOT used)

**FAIL (stop + report):** a 2xx would mean the insecure default literal is live.

---

### C6 — Fresh deploy rolls cleanly with zero 5xx (now using real ALB access logs)

**Step 1 — Trigger the rolling redeploy:**

```bash
aws ecs update-service --cluster ppcrv-prod --service ppcrv-prod-api \
  --force-new-deployment --profile ppcrv-prod --region ap-southeast-1
```

**Step 2 — Watch `/healthz` stay 200 during the swap** (Ctrl-C to stop):

```bash
while true; do printf '%s ' "$(date +%T)"; curl -s -o /dev/null -w '%{http_code}\n' --max-time 10 $ALB/healthz; sleep 2; done
```

[ ] Trigger a fresh **deploy** (`aws ecs update-service --force-new-deployment`) and watch the CloudWatch logs during the rolling swap → confirm zero 5xx on the ALB access logs, and that old tasks drain cleanly before new tasks take traffic

**Step 3 — Watch the ECS service drain cleanly** (old tasks stop before new ones take traffic):

```bash
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-api \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'services[0].{deployments:deployments[].{status:status,running:runningCount,desired:desiredCount},events:events[0:5].message}' --output text
```

**Step 4 — Confirm zero 5xx on the ALB access logs.** ALB access logging is **now enabled** (bucket `ppcrv-alb-logs-023894313831-ap-southeast-1`, prefix `ppcrv-prod`). Logs arrive every ~5 min per ALB node at:

```
s3://ppcrv-alb-logs-023894313831-ap-southeast-1/ppcrv-prod/AWSLogs/023894313831/elasticloadbalancing/ap-southeast-1/<yyyy>/<mm>/<dd>/
```

After ~5 minutes of traffic, list the newest log objects and grep for 5xx:

```bash
aws s3api list-objects-v2 --bucket ppcrv-alb-logs-023894313831-ap-southeast-1 \
  --prefix "ppcrv-prod/AWSLogs/023894313831/elasticloadbalancing/ap-southeast-1/" \
  --query 'sort_by(Contents, &LastModified)[-1:].Key' --output text \
  --profile ppcrv-prod --region ap-southeast-1
```

Download the newest `.log.gz`, decompress, and confirm **no line has a `5xx` status** in the elb_status field (the 9th space-separated field of an ALB access log line):

```bash
LOG_KEY="<paste-the-newest-key>"
aws s3 cp "s3://ppcrv-alb-logs-023894313831-ap-southeast-1/$LOG_KEY" - --profile ppcrv-prod --region ap-southeast-1 \
  | gunzip | awk '$9 >= 500 { print }' | wc -l
# expect 0
```

**PASS (all):** `/healthz` stays `200` the whole swap (never `503`), the ECS deployment ends with a `PRIMARY` deployment at `desired=2, running=2`, old tasks drain cleanly (running count briefly 2→3→2 or similar), and the access-log grep prints `0` 5xx lines.

> **First-run note:** the access-log bucket was created during this apply, so the *first* ~5-min log interval after enabling may be empty — generate a little traffic during the deploy (`curl` loop in Step 2 covers this), then wait ~5 min before Step 4's list/grep.

---

**Quick reference — what each C check proves:**
- **C0/C1** = `/healthz` 200 = app is up behind the ALB
- **C2** = login returns 201 + `ppcrv_token` cookie + JWT `role:ADMIN`
- **C3** = guarded endpoint returns data with cookie, 401 without (replaces the `/user-management` browser item)
- **C4** = wrong password → 401 (real auth)
- **C5** = `ChangeMeNow!2026` → 401 (SSM seeding, no insecure default)
- **C6** = rolling redeploy keeps `/healthz` at 200 and the **real** ALB access logs show 0 5xx

---

## D. Data Purgability (verify before relying on it)

**Context for the junior engineer:** the reset task is `ppcrv-prod-reset` (Fargate, `awsvpc`, same private subnets as the API). It refuses to run unless `CONFIRM=ppcrv` is injected via `--overrides` (the task definition never sets it). When run with the correct value it: (1) takes a pre-purge **cluster** snapshot `ppcrv-reset-<timestamp>`, (2) `TRUNCATE users, user_audit_log, parse_history, scan_records RESTART IDENTITY CASCADE`, (3) `FLUSHDB` Redis, (4) no-op S3, (5) prints a re-seed reminder. Full runbook: `infra/RESET-RUNBOOK.md`.

**Prerequisites:** every AWS command uses `--profile ppcrv-prod --region ap-southeast-1`. Confirm the account first — this is a **destructive** task:

```bash
PPCRV_ACCOUNT_ID=023894313831 bash infra/terraform/scripts/check-account.sh
```

Must print `OK: targeting PPCRV prod account 023894313831`. Do NOT proceed otherwise.

**Live values (stable):**

| Value | Detail |
|---|---|
| Reset task definition | `ppcrv-prod-reset` (family; latest active revision) |
| Private subnets | `subnet-0e5cea7b0dfb86be2`, `subnet-0603bd28a63375d48` |
| Reset security group | `sg-00419c9575099dadc` |
| Cluster / service | `ppcrv-prod` / `ppcrv-prod-api` |
| Reset log group | `/ecs/ppcrv-prod-reset` |
| Aurora cluster identifier | `ppcrv-prod` |
| Database name | `ppcrv` (NOT the cluster identifier `ppcrv-prod` — the initial DB is named after the project, not the environment) |
| Tables | `users`, `user_audit_log`, `parse_history`, `scan_records` |

**Viewing the tables during this section** — the Aurora **Data API is now enabled** (`HttpEndpointEnabled = true`), so you can run console SQL against the private cluster without a bastion or public IP:

- **Console:** **RDS → Query Editor** (or the cluster → **Actions → Query**) → select the cluster **`ppcrv-prod`**, pick the secret **`ppcrv-prod-query-editor`** **by name** from the Secrets Manager dropdown (the console lists secrets by name — do NOT type an ARN), and enter **Database name = `ppcrv`** (not `ppcrv-prod` — see the three distinct fields below). Then run e.g. `SELECT id, username, role FROM users ORDER BY id;` or `SELECT * FROM user_audit_log;`.
  - **Cluster / secret / database are three different values** — don't mix them up: **cluster** = `ppcrv-prod`, **secret** = `ppcrv-prod-query-editor`, **database** = `ppcrv`. Getting this wrong yields `database "ppcrv-prod" does not exist` (SQLState `3D000`).
  - If a raw ARN is ever needed (e.g. `--secret-arn`), the full value is `arn:aws:secretsmanager:ap-southeast-1:023894313831:secret:ppcrv-prod-query-editor-XGcRpi` — or resolve it: `aws secretsmanager describe-secret --secret-id ppcrv-prod-query-editor --query ARN --output text --profile ppcrv-prod --region ap-southeast-1`.
- **CLI (same Data API, no console):**
  ```bash
  CLUSTER_ARN=$(aws rds describe-db-clusters --db-cluster-identifier ppcrv-prod --query 'DBClusters[0].DBClusterArn' --output text --profile ppcrv-prod --region ap-southeast-1)
  SECRET_ARN=$(aws secretsmanager describe-secret --secret-id ppcrv-prod-query-editor --query ARN --output text --profile ppcrv-prod --region ap-southeast-1)
  aws rds-data execute-statement --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" \
    --database ppcrv --sql "SELECT id, username, role FROM users ORDER BY id;" \
    --profile ppcrv-prod --region ap-southeast-1
  ```
  (`rds-data:ExecuteStatement` + `secretsmanager:GetSecretValue` are needed — the `ppcrv-prod` IAM user already has AdministratorAccess.)

---

### D0 — Create a throwaway record (something to purge)

There's no web UI in Phase A, so create a test user through the API. First log in as admin (Section C2) to get `$TOKEN`, then:

```bash
curl -s -X POST $ALB/api/users -H "Content-Type: application/json" \
  -H "Cookie: pprcv_token=$TOKEN" \
  -d '{"username":"purge-test","email":"purge-test@example.com","first_name":"Purge","last_name":"Test","password":"purge-test-pass-123"}'
```

Confirm the row landed (user count should now be **2**):

```bash
curl -s -H "Cookie: pprcv_token=$TOKEN" $ALB/api/users
# or via the Data API: SELECT id, username FROM users ORDER BY id;  -> admin + purge-test
```

[ ] Create 1 throwaway test record (e.g., seed a test user via the admin UI, or insert a row via `psql` through an exec session into the API container) so you have something to purge

---

### D1 — Safety gate: run the reset task WITHOUT `CONFIRM`

```bash
aws ecs run-task --cluster ppcrv-prod --task-definition ppcrv-prod-reset --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-0e5cea7b0dfb86be2,subnet-0603bd28a63375d48],securityGroups=[sg-00419c9575099dadc],assignPublicIp=DISABLED}" \
  --profile ppcrv-prod --region ap-southeast-1

aws logs tail /ecs/ppcrv-prod-reset --follow --profile ppcrv-prod --region ap-southeast-1
```

**PASS:** logs show `CONFIRM mismatch, exiting` and the task stops non-zero. **No data was touched** — verify the `purge-test` user still exists via `GET /api/users` (count still 2).

[ ] Invoke the reset task WITHOUT `CONFIRM` env → CloudWatch logs show "CONFIRM mismatch, exiting" + exit non-zero → confirms the safety gate works

---

### D2 — Run the reset task WITH `CONFIRM=ppcrv`

```bash
aws ecs run-task --cluster ppcrv-prod --task-definition ppcrv-prod-reset --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[subnet-0e5cea7b0dfb86be2,subnet-0603bd28a63375d48],securityGroups=[sg-00419c9575099dadc],assignPublicIp=DISABLED}" \
  --overrides 'containerOverrides=[{name="reset",environment=[{name="CONFIRM",value="ppcrv"}]}]' \
  --profile ppcrv-prod --region ap-southeast-1

aws logs tail /ecs/ppcrv-prod-reset --follow --profile ppcrv-prod --region ap-southeast-1
```

**PASS (in order):** `Snapshot created: arn:aws:rds:...:cluster-snapshot:ppcrv-reset-<timestamp>` → `TRUNCATE OK` → `FLUSHDB OK` → `S3 purge: no-op in Phase A ...` → `Re-seed reminder: restart the API service ...`.

[ ] Invoke the reset task WITH `CONFIRM=ppcrv` → CloudWatch logs show the pre-purge snapshot ARN (`Snapshot created: arn:aws:rds:...:cluster-snapshot:ppcrv-reset-<timestamp>`) + "TRUNCATE OK" + "FLUSHDB OK" + re-seed hint → confirms the purge ran. **Note (exec-time amendment):** Aurora is a *cluster*, so the script uses `CreateDBClusterSnapshotCommand` (AWS SDK v3) / boto3 `create_db_cluster_snapshot` — NOT `CreateDBSnapshot` (the instance-snapshot API). Snapshot ID format: `ppcrv-reset-<Date.now()>`.

---

### D3 — Verify the snapshot exists + tables are empty

**Console (RDS → Snapshots):** filter **Type = "Cluster snapshot"**, find `ppcrv-reset-<timestamp>` (from the D2 log).

[ ] Verify the Aurora **cluster** snapshot named `ppcrv-reset-<timestamp>` now exists in **RDS → Snapshots** (filter: Type = "Cluster snapshot"). Belt-and-suspenders restore point.

**Verify the wipe** via the Data API (Query Editor or CLI) — all four tables should now be empty:

```bash
aws rds-data execute-statement --resource-arn "$CLUSTER_ARN" --secret-arn "$SECRET_ARN" \
  --database ppcrv --sql "SELECT (SELECT count(*) FROM users) AS users, (SELECT count(*) FROM user_audit_log) AS audit, (SELECT count(*) FROM parse_history) AS parse_history, (SELECT count(*) FROM scan_records) AS scans;" \
  --profile ppcrv-prod --region ap-southeast-1
```

**PASS:** `users = 0` (and the others `0`) — the `purge-test` row is gone. (No public IP, bastion, or DBeaver needed — the Data API reaches the private cluster.)

---

### D4 — Restart the API + confirm re-seed

```bash
aws ecs update-service --cluster ppcrv-prod --service ppcrv-prod-api --force-new-deployment \
  --profile ppcrv-prod --region ap-southeast-1
```

Wait for the rolling deploy to finish (`runningCount == desiredCount == 2`):

```bash
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-api \
  --query 'services[0].{running:runningCount,desired:desiredCount,deployments:deployments[].status}' \
  --profile ppcrv-prod --region ap-southeast-1
```

Then re-login with the SSM admin password (Section C2) → succeeds, and confirm the DB shows **exactly 1 user** (the re-seeded admin):

```bash
curl -s -H "Cookie: pprcv_token=$TOKEN" $ALB/api/users      # 1 user (admin), no purge-test
# or Data API: SELECT id, username, role FROM users ORDER BY id;  -> admin only
```

[ ] After the purge, restart the API service → `POST /api/auth/login` with the SSM admin password succeeds again → confirms re-seeding works after a wipe

---

### D5 — Audit trail in CloudTrail

```bash
aws cloudtrail lookup-events --lookup-attributes AttributeName=EventName,AttributeValue=RunTask \
  --profile ppcrv-prod --region ap-southeast-1
```

**PASS:** your invocation appears with `userIdentity.arn` = your IAM user ARN + a timestamp — the purge is attributable to a specific engineer, not a shared key.

[ ] In **CloudTrail → Event history**, find the `RunTask` event from your test and confirm it records your IAM user name and a timestamp → confirms the audit trail for the purge is real

---

**Quick reference — what each D check proves:**
- **D0** = seed `purge-test` (API/DB user count → 2)
- **D1** = no `CONFIRM` → `CONFIRM mismatch, exiting` (safety gate)
- **D2** = `CONFIRM=ppcrv` → snapshot + `TRUNCATE OK` + `FLUSHDB OK`
- **D3** = snapshot visible in RDS → Snapshots; all 4 tables `count = 0`
- **D4** = restart → re-login OK → user count back to 1 (re-seeded admin)
- **D5** = CloudTrail `RunTask` records your IAM identity

---

## E. Observability (verify you can find things when something breaks)

- [ ] In **CloudWatch → Log groups**, `/ecs/ppcrv-prod-api` shows streams with recent entries (app startup logs, request logs)
- [ ] In **CloudWatch → Log groups**, `/ecs/ppcrv-prod-reset` appears after the purge test
- [ ] Open the **ECS service** in the console → `ppcrv-prod-api` shows 2 running tasks, both healthy, "Running count = 2"
  - **Note (exec-time amendment — container health check probe):** the Fargate API task's ECS container `healthCheck` was changed from `curl -f http://localhost:3001/healthz` to a **Node-only** probe:
    ```
    CMD-SHELL  node -e "require('http').get({host:'127.0.0.1',port:3001,path:'/healthz'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))" || exit 1
    ```
    The `node:20-bookworm-slim` runtime image does **not** ship `curl` (or `wget`), so the old probe exited `127 / command not found` 3× in a row and ECS marked the task `UNHEALTHY` — a rolling-replace churn (the app itself was fine; the ALB's network-level TG probe was healthy all along, which is why `curl http://<ALB-DNS>/healthz` returned 200 from outside). The Node-only probe uses what's already in the image (Node), requires no `apt-get install curl` / no Dockerfile change / no image re-tag, and matches the contract the ALB TG uses (HTTP 200 on `/healthz`). When verifying: confirm both running tasks show `healthStatus = HEALTHY` in `aws ecs describe-tasks` (or the console Tasks tab), and that the service events stream no longer emits `"Amazon ECS replaced N tasks due to an unhealthy status"`. (If a future engineer wants in-container `curl` for `aws ecs execute-command` ad-hoc debugging, switch the base image or add `apt-get install -y --no-install-recommends curl` to the Dockerfile runtime stage + revert the healthCheck to `curl`.)
- [ ] Run a basic **CloudWatch Logs Insights** query — confirm you can search by timestamp and find errors when they occur (set this up before you need it)
- [ ] Confirm **Container Insights** is enabled (ECS cluster → "Monitor" tab shows CPU/memory utilization charts)

---

## F. Terraform State & Repo Hygiene

- [ ] In **S3 → the state bucket** (`ppcrv-tfstate-<account-id>-ap-southeast-1`), the object `ppcrv/prod/terraform.tfstate` exists and has **multiple versions** (open the object → "Versions" tab) — confirms versioning is on (rollback path is real)
- [ ] In **DynamoDB → the `ppcrv-tfstate-lock` table**, after a `terraform plan` there's a LockID item which disappears when plan is done
- [ ] `git status` from repo root shows no credentials, no `.tfstate` files, no `terraform.tfvars` (only `terraform.tfvars.example` committed), no `*.auto.tfvars` — confirms secrets haven't leaked into the repo
- [ ] `terraform plan` after the full apply shows **"No changes. Infrastructure is up-to-date."** — confirms no state drift during setup
- [ ] Run `terraform state list` → confirm all expected resources are tracked (no orphaned AWS resources that exist but aren't in state)

---

## G. Cost Sanity Check (against the ~$73/mo estimate)

- [ ] In **AWS Billing → Billing dashboard**, after ~24 hours:
  - [ ] Estimated charges show a daily rate consistent with ~$73/mo (~$2.40/day at idle)
  - [ ] No surprise charge spikes on services NOT in Phase A scope (e.g., Lambda, SNS, SQS, CloudFront, Kinesis, etc.)
- [ ] AWS Budgets (if the cost-control step was set up) shows 0 breaches and is emailing the right operator

---

## H. Operator Readiness (recommended, not a hard gate)

- [ ] The infra README, the RESET-RUNBOOK.md, and the current AWS account ID (`<PPCRV_ACCOUNT_ID>` filled in) are committed to the repo in `infra/terraform/` and `infra/`
- [ ] A `git clone` + `terraform init` from a fresh clone works (validates the state backend + provider pin are correct)
- [ ] You can independently: deploy a new image tag, run the purge, restore Aurora from a snapshot
- [ ] (Recommended) Another engineer on the team can follow the "Setup for new developers" README section end-to-end without your help — reduces single-person dependency
- [ ] (Recommended) A second engineer can independently deploy, purge, and restore — strong resilience against bus factor

---

## Gate Signoff (do not proceed to A.2 until all pass)

- [ ] All Section A–G items checked
- [ ] Section H recommended items reviewed (even if not all pass)
- [ ] Agentic verification items in plan section 2.17 also pass
- [ ] At least one full application update cycle (build → push → terraform apply rolling swap → confirm) executed successfully
- [ ] At least one full purge cycle (run reset task → restart API → confirm re-seed) executed successfully
- [ ] Cost tracking shows ~$73/mo ± 20% — no runaway charges
- [ ] No open Phase A defects blocking user-facing flows

**Phase A exec-time amendments (verified during the live deploy):**
- Aurora is on **`aurora-postgresql` 16.14** (PG16, confirmed available in `ap-southeast-1` via the `aws` MCP `DescribeDBEngineVersions`).
- Redis uses **`aws_elasticache_replication_group`** (single-node, `num_node_groups=1`, `replicas_per_node_group=0`) — `at_rest_encryption_enabled` is only supported on the replication-group resource, not `aws_elasticache_cluster`. Single node preserves the ~$15/mo cost target.
- Aurora master password and `/ppcrv/prod/pg-password` SSM param hold the **same** random value — the API connects as Aurora master user `ppcrv_admin`, so `PGPASSWORD` must match.
- ECS task defs pin **`runtime_platform { cpu_architecture = "ARM64" }`** because local `docker build` on Apple Silicon produces arm64 images; Fargate's default x86_64 runtime would crash them with `exec format error`. Future x86_64 builders should either rebuild for `linux/amd64` (use `docker buildx build --platform linux/amd64`) OR keep the ARM64 platform pin (Graviton is also slightly cheaper).
- The pre-purge Aurora snapshot uses **`CreateDBClusterSnapshotCommand`** (`rds:CreateDBClusterSnapshot` on `cluster-snapshot:ppcrv-reset-*`), NOT `CreateDBSnapshot` — Aurora is a *cluster*, and the instance-snapshot API does not accept a cluster ID.
- The reset task uses **TWO** IAM roles: `reset_exec` (with `AmazonECSTaskExecutionRolePolicy` so Fargate can pull the image + write logs + inject SSM secrets) and `reset` (the runtime task role scoped ONLY to `rds:CreateDBClusterSnapshot` on the cluster/cluster-snapshot ARNs — explicitly NOT granted to the running API role, preserving the brief's "compromised API cannot self-wipe" guarantee).
- The auth cookie name baked into `apps/api/src/modules/auth/auth.types.ts` is literally **`pprcv_token`** (and `pprcv_session`), with the letters `r-c` in the order written — NOT `ppcrv_token` (the project-name PPCRV order). The smoke test script and any future scripts must use the actual constant. The `ppcrv_token` name was an unintentional r/c transposition in the source; left unchanged in Phase A so the running app keeps emitting the cookies clients already receive.
- ECR scan-on-push flagged the API image at `4b0da0a` with **5 CRITICAL + 20 HIGH + 16 MEDIUM + 4 LOW findings** — typical for the un-hardened `node:20-bookworm-slim` base. Phase A accepts this risk (the ALB is the only public entry point and `ppcrv_admin`'s password is SSM-generated); Phase A.2 HA/hardening slice will address (rebuild from a slimmer distroless base + pin package versions + add SCA to the deploy flow).
- The Fargate API task's **ECS container `healthCheck`** uses a **Node-only** probe (`node -e "require('http').get(...).on('error',()=>process.exit(1))"`) instead of `curl -f http://localhost:3001/healthz / || exit 1`. The `node:20-bookworm-slim` runtime image does not ship `curl`, so the curl probe exited `127` 3× and ECS marked tasks `UNHEALTHY` despite the app serving `/healthz` fine (the ALB TG was healthy). No Dockerfile change or image re-push was needed — the node command is already in the image. See Section E for the verify step.
- The `opencode.jsonc` `aws` MCP server `timeout` is `30000` (not the plan's `10000`) — the `mcp-proxy-for-aws` proxy's SigV4 handshake to `https://aws-mcp.us-east-1.api.aws/mcp` plus `uvx` cold-start exceeds 10 seconds on macOS, causing a spurious "failed" status. 30 seconds gives reliable connection.
- **ALB access logging is enabled** (added during Section C6 enablement, not in the original plan): the `aws_lb` resource now has an `access_logs` block pointing at a dedicated S3 bucket `ppcrv-alb-logs-<account-id>-<region>` (prefix `ppcrv-prod`). The bucket policy grants `s3:PutObject` to the modern `logdelivery.elasticloadbalancing.amazonaws.com` service principal (current per the `aws` MCP docs) on `.../AWSLogs/<account>/*`, with `BucketOwnerEnforced` ownership, SSE-S3 (SSE-KMS is unsupported for ELB access-log buckets), a public-access block (all true), and a 90-day expiry lifecycle. Gotcha hit during apply: the first `terraform apply` failed with `InvalidConfigurationRequest: Access Denied for bucket` because the bucket + policy were created only ~1–2 s before the LB's `ModifyLoadBalancerAttributes` validated them (eventual consistency); re-running apply ~2 min later succeeded with no config change. See Section C6 Step 4 for the 5xx grep.
- **Aurora Data API + Query Editor secret are enabled** (added for Section D table-checking, not in the original plan): the `aws_rds_cluster` now sets `enable_http_endpoint = true` (and `apply_immediately = true`), and a Secrets Manager secret `ppcrv-prod-query-editor` (KMS-encrypted with the secrets CMK) stores the Aurora master credentials (`ppcrv_admin` / the same random password, `engine=postgres`, `host`, `port=5432`, `dbname=ppcrv`). This lets the engineer run SQL against the private cluster from the **RDS → Query Editor** console (or `aws rds-data execute-statement`) with no public IP, bastion, or DBeaver. The Data API is IAM-authenticated and connectionless; cost is negligible (~$0.35/1M requests). Verified live: `HttpEndpointEnabled = true` and a `SELECT username, role FROM users` returned the seeded admin row. Security note: this is an extra, IAM-gated SQL surface — acceptable for the 3-month dev window; revoke/remove before real users if desired.

---

**Verified by:** ___________ **Date:** ___________

**Reviewer (if Section H second-engineer check applies):** ___________ **Date:** ___________