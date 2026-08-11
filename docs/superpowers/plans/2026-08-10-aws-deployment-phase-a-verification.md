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
- [ ] In **ElastiCache → Redis → Security group**, the `cache.t3.small` cluster is in a private subnet group and its SG allows 6379 only from the API SG
- [ ] In **IAM → Roles**, the Fargate **task role** has no AWS managed policies granting AWS API access beyond `logs:CreateLogStream/PutLogEvents` (the running app has no business talking to AWS APIs at runtime)
- [ ] In **IAM → Roles**, the **reset task** role is a SEPARATE role from the API task role and scoped ONLY to `ssm:GetParameters` + `rds:CreateDBSnapshot` (no broader access)
- [ ] In **Systems Manager → Parameter Store**, all 5 `/ppcrv/prod/*` params show `Type = SecureString` and a KMS key ID (not plaintext)
- [ ] In **KMS → Customer managed keys**, the `ppcrv-prod-secrets-cmk` shows `Key rotation = Enabled`

---

## B. Network & Reachability (verify from inside the VPC and from your laptop)

- [ ] From a running API task (via `aws ecs execute-command` exec into the container, or by tailing CloudWatch for startup errors), confirm the API can **resolve** the Aurora endpoint and the Redis endpoint and **connect** on the right ports
- [ ] From the same exec session, confirm **egress to ECR + SSM works** (the task pulled its image + secrets at startup — if it's running, this is already proven)
- [ ] From **your laptop**, confirm the Aurora + Redis endpoints are **NOT reachable**: `psql -h <aurora-endpoint> -U ppcrv_admin` should hang/timeout (SG blocks it). If it connects from outside the VPC, the SG is wrong.
- [ ] From your laptop, confirm the **ALB DNS** IS reachable on HTTP 80 (curl works) and returns the API health — the only public entry point

---

## C. Application Behavior (verify in browser + API client)

- [ ] Open `http://<ALB-DNS>/healthz` in a browser → see a 200 / "ok" response
- [ ] `POST http://<ALB-DNS>/api/auth/login` with admin username (from SSM `/ppcrv/prod/default-admin-user`) + password (from `aws ssm get-parameter --name /ppcrv/prod/default-admin-password --with-decryption --query Parameter.Value --output text`):
  - [ ] Returns 200 with a `Set-Cookie: jwt=...` header
  - [ ] The JWT decodes (paste at jwt.io) and shows `role: ADMIN`
  - [ ] A subsequent authenticated GET (e.g., `/api/users`) with the cookie returns data, not 401
- [ ] A **deliberate wrong password** returns 401 (confirms auth actually checks the password)
- [ ] Confirm the **default admin account was seeded from SSM, not from the `ChangeMeNow!2026` literal**:
  - [ ] Login with the SSM password → succeeds
  - [ ] Login with `ChangeMeNow!2026` → fails (proves the env override worked and the `.env.example` default was NOT used)
- [ ] After login as admin, browse to **`/user-management`** (or invoke `GET /api/users` with the cookie) → list at least one user (the seeded admin)
- [ ] Trigger a fresh **deploy** (`aws ecs update-service --force-new-deployment` or a no-op `terraform apply` with the same image tag) and watch the CloudWatch logs during the rolling swap → confirm zero 5xx on the ALB access logs, and that old tasks drain cleanly before new tasks take traffic

---

## D. Data Purgability (verify before relying on it)

- [ ] Create 1 throwaway test record (e.g., seed a test user via the admin UI, or insert a row via `psql` through an exec session into the API container) so you have something to purge
- [ ] Invoke the reset task WITHOUT `CONFIRM` env → CloudWatch logs show "CONFIRM mismatch, exiting" + exit non-zero → confirms the safety gate works
- [ ] Invoke the reset task WITH `CONFIRM=ppcrv` → CloudWatch logs show the pre-purge snapshot ARN + "TRUNCATE OK" + "FLUSHDB OK" + re-seed hint → confirms the purge ran
- [ ] Verify the Aurora snapshot named `ppcrv-reset-<timestamp>` now exists in **RDS → Snapshots** (belt-and-suspenders restore point)
- [ ] After the purge, restart the API service → `POST /api/auth/login` with the SSM admin password succeeds again → confirms re-seeding works after a wipe
- [ ] In **CloudTrail → Event history**, find the `RunTask` event from your test and confirm it records your IAM user name and a timestamp → confirms the audit trail for the purge is real

---

## E. Observability (verify you can find things when something breaks)

- [ ] In **CloudWatch → Log groups**, `/ecs/ppcrv-prod-api` shows streams with recent entries (app startup logs, request logs)
- [ ] In **CloudWatch → Log groups**, `/ecs/ppcrv-prod-reset` appears after the purge test
- [ ] Open the **ECS service** in the console → `ppcrv-prod-api` shows 2 running tasks, both healthy, "Running count = 2"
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

---

**Verified by:** ___________ **Date:** ___________

**Reviewer (if Section H second-engineer check applies):** ___________ **Date:** ___________