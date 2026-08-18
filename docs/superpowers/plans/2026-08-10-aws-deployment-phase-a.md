# AWS Production Deployment — Phase A Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up a single production AWS environment for the PPCRV revamp app (NestJS API + Docker images), wire AWS Agent Toolkit MCP into OpenCode, and provide a controlled, audit-logged mechanism to purge dev-team test data before real users take over.

**Architecture (Phase A MVP):** VPC (public + private subnets, NAT GW) → public ALB → Fargate API task (NestJS, image from ECR, env from SSM SecureString) → private Aurora Serverless v2 Postgres + private ElastiCache Redis (single node). Terraform state in S3 + DynamoDB lock (remote). A separate one-shot ECS "reset" task performs the pre-go-live purge. Deployed from laptop via `terraform apply`; **no CI/CD pipeline in Phase A**.

**Tech Stack:** Terraform >= 1.7 (AWS provider ~> 5.0), Docker, Node 20 (NestJS), Python 3.12 (ETL, stubbed), Next.js (web, stubbed), AWS services: VPC, ALB, ECS-Fargate, ECR, Aurora Serverless v2, ElastiCache Redis, SSM Parameter Store, KMS, CloudWatch Logs. Region: `ap-southeast-1`.

---

## Confirmed Decisions (from planning conversation)

| Decision | Choice | Rationale |
|---|---|---|
| Environment | **Production only** (no dev/staging) | Time constraints; build properly as prod from day 1 |
| Region | `ap-southeast-1` (Singapore) | Matches existing `~/.aws/config`; lowest latency for PH users |
| Terraform state | **Remote** (S3 bucket + DynamoDB lock) | Prod-only — local state on laptop is a single point of failure |
| Pipeline / CI | **None in Phase A** (laptop `terraform apply`) | Defer pipeline to Phase B once Phase A is working |
| IaC tool | **Terraform only** (no CDK) | Matches docs/v3 portability goal (GCP/Azure provider swaps) |
| Phase A scope | **MVP subset** (runnable API core) | Defer UI hosting, ETL Fargate, S3 trigger, SNS/SQS, Athena to Phase A.2 |
| Dockerfiles | **Yes, include** (none exist today) | Fargate needs images; ECR repos + Dockerfiles created in Phase A |
| Custom domain | **No** (AWS default DNS for now) | Route53 + ACM deferred to Phase A.2 |
| Repo layout | `infra/terraform/` + `infra/reset/` | IaC lives at repo root, not per-app |
| Redis HA | **Single node** `cache.t3.small` | Matches docs/v3 MVP cost target; multi-AZ deferred |
| Aurora idle | **min_capacity = 0.5 ACU** | Stays warm; avoids cold-start for users; ~$15/mo idle |
| Purge mechanism | **One-shot ECS reset task** | DB stays private; reset role separate from API role; CloudTrail-logged |
| AWS MCP into OpenCode | **Yes, via local proxy** (`uvx mcp-proxy-for-aws`) | OpenCode remote-MCP can't do AWS SigV4; proxy required |

---

## What the App Already Does (no code change needed)

Verified by reading source — the codebase is already prod-ready:

- **Prod enforcement:** `apps/api/src/modules/auth/auth.module.ts:16` throws on boot if `JWT_SECRET` missing or `<32` chars when `NODE_ENV=production`. Terraform must inject a real ≥32-char secret from SSM or the API refuses to start.
- **Env wiring:** Postgres via `PGHOST/PGDATABASE/PGUSER/PGPASSWORD` (standard libpg, e.g. `apps/api/src/modules/users/users.service.ts:46`, `scan.service.ts:15`, `precinct.service.ts:10`, `auth.service.ts:45`, `parse-history.service.ts:42`). Redis via `REDIS_URL` (`apps/api/src/modules/redis/redis.service.ts:11`). No code edits required — Fargate injects these from SSM.
- **Default admin seed:** `apps/api/src/modules/users/users.service.ts:78-104` seeds a single `ADMIN` user on first boot (only when `users` table absent) from `DEFAULT_ADMIN_USERNAME`/`DEFAULT_ADMIN_PASSWORD`. Terraform will inject strong random passwords via SSM — **never** the `ChangeMeNow!2026` literal from `.env.example`.
- **Tables auto-created** (all `CREATE TABLE IF NOT EXISTS`, idempotent): `users` + `user_audit_log` (`users.service.ts:11,30`), `parse_history` (`parse-history.service.ts:24`), `scan_records` (`scan.service.ts:27`). These are the purge targets.

---

## Part 1 — Wire AWS Agent Toolkit MCP into OpenCode

**Objective:** Give OpenCode access to the AWS MCP Server (300+ AWS APIs via a single authenticated endpoint, sandboxed Python script execution, real-time AWS docs search) so subsequent AWS work uses current APIs rather than training-cutoff knowledge.

**Prerequisites verified (read-only):**
- ⚠️ AWS CLI installed and `~/.aws/credentials` + `~/.aws/config` present — but the current `default` profile points at the wrong account. **Before running Part 1 Task 1.4 (MCP verification) or any Part 2 apply, create the `ppcrv-prod` profile per the "AWS Account & Credentials" section at the top of Part 2.** Until that profile exists, the `aws` MCP tool and Terraform would target a personal/test account, not PPCRV prod.
- ❌ `uv`/`uvx` not installed → required (AWS MCP Server runs via the `mcp-proxy-for-aws` proxy that handles AWS SigV4 — OpenCode's native `type:"remote"` MCP can't do SigV4)
- ❌ No project-level `opencode.json` (only a global `~/.config/opencode/opencode.jsonc` with the superpowers plugin)

---

### Task 1.1: Install `uv` (provides `uvx`)

- [ ] Run: `brew install uv`
- [ ] Verify: `uvx --version` prints a version string

---

### Task 1.2: Create project-level `opencode.jsonc` at repo root

**File:** `opencode.jsonc` (new, repo root — will be committed so the team shares the MCP config)

**Contents:**
```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "aws": {
      "type": "local",
      "command": [
        "uvx",
        "mcp-proxy-for-aws@1.6.4",
        "https://aws-mcp.us-east-1.api.aws/mcp",
        "--metadata",
        "AWS_REGION=ap-southeast-1",
        "--profile",
        "ppcrv-prod"
      ],
      "enabled": true,
      "timeout": 10000
    }
  }
}
```

**Why `type:"local"` + proxy:** OpenCode's `type:"remote"` MCP cannot perform AWS SigV4 authentication — the proxy is required. Version `@1.6.4` pinned per the toolkit's supply-chain guidance (bumpable via PyPI). The MCP endpoint stays `us-east-1` (the only managed region); `AWS_REGION=ap-southeast-1` in metadata steers API calls to your deploy region. The `--profile ppcrv-prod` flag targets the dedicated deploy IAM user in the PPCRV account (see "AWS Account & Credentials" section in Part 2). **Verify at execution time that the `mcp-proxy-for-aws` proxy supports `--profile`; if not, fall back to setting `AWS_PROFILE=ppcrv-prod` as an env var before launching opencode (or before running the `uvx` command) — same effect.**

- [ ] Write `opencode.jsonc` at repo root
- [ ] Restart opencode (or run `opencode mcp list`) so the new server is discovered

---

### Task 1.3: Append "AWS tooling" rule to `AGENTS.md`

**File:** `AGENTS.md` (modify — append a new section at the end)

**Content to append:**
```markdown
## AWS Tooling

For any AWS-related task (infrastructure, services, IAM, deployment), prefer the `aws` MCP server tools (configured in `opencode.jsonc`) over guessing at AWS APIs:

- Use the `aws` MCP doc-search tool before writing AWS resource configurations, so you reference current API behavior rather than training-cutoff knowledge.
- Use the `aws` MCP CLI execution tool to verify resources/state in the `ap-southeast-1` account when a read would confirm a plan (e.g., check whether a resource already exists before declaring `terraform apply` will create it).
- Never write AWS SDK calls or Terraform resources for services newer than your training cutoff (e.g., Aurora Serverless v2 specifics, S3 Tables, Bedrock AgentCore) without first fetching current docs via the `aws` MCP.
- Keep secrets in SSM Parameter Store (SecureString, KMS-encrypted) — never hardcode credentials or the `ChangeMeNow!2026` literal in Terraform, Dockerfiles, or env files committed to the repo.
```

- [ ] Append the section to `AGENTS.md`

---

### Task 1.4: Verify AWS MCP is connected

- [ ] Run `opencode mcp list` → the `aws` server shows as connected with tools registered
- [ ] Smoke test (requires the `ppcrv-prod` profile from Part 2's "AWS Account & Credentials" section to be set up first): ask "use the aws tool to list S3 buckets in ap-southeast-1" — confirm the returned account ID matches `<PPCRV_ACCOUNT_ID>`
- [ ] Docs test (no creds needed): ask "use the aws tool to search docs for Aurora Serverless v2 scaling configuration"

---

## Part 2 — Phase A Production Deployment

### AWS Account & Credentials (foundational — set up before any Terraform)

**Target AWS account:** `<PPCRV_ACCOUNT_ID>` (12-digit ID — fill in from the PPCRV account admin). All Phase A resources are deployed into this account, in `ap-southeast-1`.

**Authentication model: existing developer IAM users + named local profile.**

Each developer already has an IAM user in the PPCRV account with `AdministratorAccess` (verified with the admin). Developers generate their **own** access key for their **own** IAM user and store it locally under a shared profile name (`ppcrv-prod`). No shared deploy user, no shared keys — CloudTrail attributes every action to the specific engineer via their IAM user ARN.

**One-time setup (per developer, in the PPCRV AWS account console):**

Each developer runs these steps for themselves (they have console access via their own IAM user):

1. Sign in to the AWS Management Console with your existing IAM user in account `<PPCRV_ACCOUNT_ID>`.
2. Open the IAM console → **Users** → select your own user → **Security credentials** tab.
3. Under **Access keys**, choose **Create access key**. Choose use case **"Command Line Interface (CLI)"** (or "Local code" — either works; the warning about CLI is informational).
4. Copy the **Access key ID** and **Secret access key** immediately — the secret is shown only once. Store it in a password manager (1Password, Bitwarden, etc.). **Do not email it, do not commit it, do not paste it in chat.**
5. (Recommended) Set a console reminder or calendar event for **week 6 of the 3-month window** to rotate this key (IAM → your user → Security credentials → Create another access key → update your `~/.aws/credentials` → deactivate + delete the old key).

**End-of-window cleanup (per developer, when the 3-month production window ends):**

6. Return to IAM → your user → Security credentials → **deactivate** then **delete** the access key you created in step 3. (Or, if the IAM user itself is no longer needed, the admin can delete the user.) This bounds the credential lifetime to the project window.

**Per-developer local setup (NOT committed to the repo):**
```ini
# ~/.aws/credentials
[ppcrv-prod]
aws_access_key_id = AKIA...        # YOUR OWN IAM user's access key
aws_secret_access_key = ...        # YOUR OWN IAM user's secret key
```
```ini
# ~/.aws/config
[profile ppcrv-prod]
region = ap-southeast-1
```

**Terraform provider pin (in `infra/terraform/versions.tf`):**
```hcl
provider "aws" {
  profile = var.aws_profile
  region  = var.region
}
```
with `variable "aws_profile" { default = "ppcrv-prod" }` in `variables.tf`. This makes Terraform refuse to run unless the `ppcrv-prod` profile is resolvable — a developer whose `default` profile points at a personal/sandbox account gets an authentication error instead of a wrong-account deploy.

**Pre-apply account-check script (`infra/terraform/scripts/check-account.sh`):**
```bash
#!/usr/bin/env bash
set -euo pipefail
EXPECTED_ACCOUNT="<PPCRV_ACCOUNT_ID>"
ACTUAL_ACCOUNT=$(aws sts get-caller-identity --profile ppcrv-prod --query Account --output text)
if [ "$ACTUAL_ACCOUNT" != "$EXPECTED_ACCOUNT" ]; then
  echo "ERROR: active account ($ACTUAL_ACCOUNT) does not match expected ($EXPECTED_ACCOUNT). Aborting."
  exit 1
fi
echo "OK: targeting PPCRV prod account $ACTUAL_ACCOUNT"
```
Developers run this before `terraform apply` (or it's wired into a `make plan` / `make apply` target). Exit non-zero on mismatch → prevents wrong-account deploys.

**AWS MCP proxy + OpenCode (Part 1):** the `aws` MCP server must target the same account. Update `opencode.jsonc` to pass the profile:
```jsonc
"command": [
  "uvx", "mcp-proxy-for-aws@1.6.4",
  "https://aws-mcp.us-east-1.api.aws/mcp",
  "--metadata", "AWS_REGION=ap-southeast-1",
  "--profile", "ppcrv-prod"
]
```
*(Verify at execution time that the `mcp-proxy-for-aws` proxy supports `--profile`; if not, fall back to setting `AWS_PROFILE=ppcrv-prod` as an env var before launching opencode — same effect.)*

**No credentials in the repo, ever:**
- `~/.aws/credentials` stays local (outside the repo)
- `infra/terraform/terraform.tfvars` holds non-secret variables only (region, project, image tag, ACU sizing)
- Secrets (DB passwords, JWT) are generated by the `secrets` Terraform module and stored in SSM Parameter Store (AWS-managed, KMS-encrypted) — never in the repo, never on disk outside AWS
- The repo carries only the profile *name* (`ppcrv-prod`) as a non-secret convention

**README docs section** (`infra/terraform/README.md`) — add a "Setup for new developers" block:
1. In the PPCRV AWS console, sign in with your IAM user → IAM → Users → yourself → Security credentials → Create access key (CLI use case). Store the secret in a password manager.
2. Add the key to `~/.aws/credentials` under `[ppcrv-prod]`.
3. Add `[profile ppcrv-prod]` with `region = ap-southeast-1` to `~/.aws/config`.
4. Run `bash infra/terraform/scripts/check-account.sh` to verify you're targeting `<PPCRV_ACCOUNT_ID>`.
5. `cd infra/terraform && terraform init && terraform plan`.
6. Set a calendar reminder for week 6 to rotate your access key (deactivate + delete the old one).
7. When the 3-month production window ends, deactivate + delete your access key in IAM.

---

### 2.1 Repo layout (files to be created)

```
infra/
  terraform/
    state-bootstrap/
      main.tf              # standalone mini-stack: S3 state bucket + DynamoDB lock table
      backend.tf           # local state for THIS bootstrap stack only
      outputs.tf           # bucket name + lock table name for the main stack's backend block
      variables.tf
    versions.tf            # terraform >= 1.7, provider "aws" ~> 5.0
    backend.tf             # backend "s3" {} pointing at state-bootstrap bucket, DynamoDB lock
    variables.tf          # region, project prefix, git-sha image tag, db/acu sizing, secret names
    main.tf               # module composition (vpc, ecr, alb, fargate-api, aurora, elasticache, secrets)
    outputs.tf            # ALB DNS, ECR URIs, Aurora endpoint, Redis endpoint, reset task ARN
    terraform.tfvars.example
    README.md             # how to init + apply locally
    scripts/
      check-account.sh    # pre-apply guard: verifies active AWS account == <PPCRV_ACCOUNT_ID>
    modules/
      vpc/
        main.tf           # VPC, 2 AZ public+private subnets, IGW, NAT GW, route tables
        variables.tf
        outputs.tf
      ecr/
        main.tf           # 4 ECR repos (api, etl, web, reset) + lifecycle policy + scan-on-push
        variables.tf
        outputs.tf
      alb/
        main.tf           # public ALB, target group (port 3001, dereg 120s), listener 80 -> TG
        variables.tf
        outputs.tf
      fargate-api/
        main.tf           # ECS cluster, task def (image=var.image_tag), service, exec+task roles, log group
        variables.tf
        outputs.tf
      aurora/
        main.tf           # Aurora Serverless v2 PG, min 0.5 ACU, deletion_protection, backup 7d, encrypted
        variables.tf
        outputs.tf
      elasticache/
        main.tf           # cache.t3.small single node, subnet group, SG (6379 from API SG)
        variables.tf
        outputs.tf
      secrets/
        main.tf           # random_password + aws_ssm_parameter SecureString for each secret + KMS CMK
        variables.tf
        outputs.tf
  reset/
    index.ts             # purge script: CONFIRM gate, snapshot, TRUNCATE, FLUSHDB, re-seed hint
    package.json
    Dockerfile           # Node 20 alpine + pg + ioredis
  RESET-RUNBOOK.md       # how + when to invoke the purge
apps/api/Dockerfile       # multi-stage Node 20 + pnpm turbo build -> runtime
apps/etl/Dockerfile       # Python 3.12 + DuckDB (built for Phase A.2; ECR repo ready now)
apps/web/Dockerfile       # Next.js standalone (built for Phase A.2; ECR repo ready now)
```

---

### Task 2.2: State bootstrap stack (`infra/terraform/state-bootstrap/`)

**Purpose:** A standalone mini-stack that creates the S3 bucket + DynamoDB lock table Terraform will use for remote state. This bootstrap stack uses its own tiny local state (it can't reference the bucket it's creating). Run once, then never again.

**Resources:**
- `aws_s3_bucket` named `ppcrv-tfstate-<account-id>-ap-southeast-1` — versioned, AES-256 encrypted, public-access-blocked, lifecycle policy (noncurrent versions expire after 90 days)
- `aws_dynamodb_table` named `ppcrv-tfstate-lock` — billing_mode PAY_PER_REQUEST, attribute `LockID` (String)

- [ ] Write `state-bootstrap/main.tf`, `backend.tf` (local), `variables.tf`, `outputs.tf`
- [ ] Run: `cd infra/terraform/state-bootstrap && terrafook init && terraform apply`
- [ ] Record bucket name + lock table name for the main stack's `backend.tf`

---

### Task 2.3: Main stack root files

**File:** `infra/terraform/versions.tf`
```hcl
terraform {
  required_version = ">= 1.7"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
    random = { source = "hashicorp/random", version = "~> 3.6" }
  }
}
```

**File:** `infra/terraform/backend.tf`
```hcl
terraform {
  backend "s3" {
    bucket       = "ppcrv-tfstate-<account-id>-ap-southeast-1"  # from state-bootstrap output
    key          = "ppcrv/prod/terraform.tfstate"
    region       = "ap-southeast-1"
    dynamodb_table = "ppcrv-tfstate-lock"
    encrypt      = true
  }
}
```

**File:** `infra/terraform/variables.tf` — `region`, `project` (= "ppcrv"), `environment` (= "prod"), `image_tag` (git SHA), `aurora_min_acu` (= 0.5), `aurora_max_acu` (= 8), `redis_node_type` (= "cache.t3.small"), `api_desired_count` (= 2), `allowed_cidr_blocks` (empty — no custom domain yet).

**File:** `infra/terraform/terraform.tfvars.example` — placeholder values with comments.

**File:** `infra/terraform/main.tf` — module composition (vpc → secrets → ecr → aurora → elasticache → alb → fargate-api). Modules depend on `module.vpc` and `module.secrets`.

**File:** `infra/terraform/outputs.tf` — `alb_dns`, `ecr_api_uri`, `aurora_endpoint`, `redis_primary_endpoint`, `reset_task_arn`, `ecs_cluster_name`.

- [ ] Write `versions.tf`, `backend.tf`, `variables.tf`, `terraform.tfvars.example`, `main.tf`, `outputs.tf`
- [ ] `terraform fmt` and `terraform validate` pass

---

### Task 2.4: `modules/vpc/`

**Resources:**
- `aws_vpc` (CIDR 10.0.0.0/16, enableDNSHostnames + enableDNSSupport true)
- 2 × `aws_subnet` public (10.0.0.0/24, 10.0.1.0/24) — map_public_ip_on_launch true
- 2 × `aws_subnet` private (10.0.2.0/24, 10.0.3.0/24) — for Fargate, Aurora, Redis
- `aws_internet_gateway`
- 1 × `aws_nat_gateway` in public subnet AZ-a + EIP (single NAT to control cost; accept single-AZ egress risk for prod MVP)
- `aws_route_table` public → IGW; `aws_route_table` private → NAT
- `aws_route_table_association` ×4
- **Security groups:**
  - `alb_sg` — ingress 80, 443 from `0.0.0.0/0`; egress all
  - `api_sg` — ingress 3001 from `alb_sg` only; egress all
  - `aurora_sg` — ingress 5432 from `api_sg` only; egress none
  - `redis_sg` — ingress 6379 from `api_sg` only; egress none
  - `reset_sg` — ingress none; egress all (ephemeral task, reaches Aurora + Redis + RDS API)

**Outputs:** `vpc_id`, `public_subnet_ids`, `private_subnet_ids`, `api_sg_id`, `aurora_sg_id`, `redis_sg_id`, `alb_sg_id`, `reset_sg_id`.

- [ ] Write `modules/vpc/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes

---

### Task 2.5: `modules/secrets/`

**Resources:**
- `aws_kms_key` `ppcrv-prod-secrets-cmk` — enable_key_rotation = true
- `random_password` ×4: `jwt_secret` (length 48, special=false), `aurora_master_password` (length 32, special=true), `default_admin_password` (length 24).
- `random_password` `default_admin_username` = keep simple — use a fixed sensible default like `admin` (the app expects this; it's not secret, just a username). Actually: do NOT make the username random — make it a variable defaulting to `admin`, but the **password** is random.
- `aws_ssm_parameter` (type `SecureString`, key_id = CMK) ×5:
  - `/ppcrv/prod/jwt-secret`
  - `/ppcrv/prod/aurora-master-password`
  - `/ppcrv/prod/pg-password` → **holds the SAME value as `aurora-master-password`** (see "pg_password = aurora_master_password" note below)
  - `/ppcrv/prod/default-admin-user` → value = "admin" (not secret, but kept in SSM for consistency)
  - `/ppcrv/prod/default-admin-password`
- **Decision (exec-time amendment):** the API connects to Aurora as the master user `ppcrv_admin` with `PGPASSWORD`. For the API to authenticate, `PGPASSWORD` (read from `/ppcrv/prod/pg-password`) **must equal** the Aurora master password (`/ppcrv/prod/aurora-master-password`). No separate DB role is provisioned in Phase A (the app's `onModuleInit` needs CREATE privileges, which the master user has). Therefore only **one** `random_password.aurora_master_password` is created and stored in **both** SSM params (`aurora-master-password` and `pg-password`). This keeps the verification checklist's 5-param count intact. A sensitive output `aurora_master_password` passes the value to the Aurora module's `master_password`. Both SSM params carry `lifecycle { ignore_changes = [value] }` so manual rotations stick.
- **Important:** `random_password` resources will regenerate on every `terraform apply` unless `keepers` blocks or `lifecycle { ignore_changes = [length] }` are added. The random_password resource's output is only used at initial creation; subsequent applies do NOT overwrite the SSM value because of the `lifecycle { ignore_changes = [value] }` on the parameter.

**Outputs:** `ssm_parameter_arns` (map), `kms_key_arn`, `aurora_master_password` (sensitive — passed to the Aurora module).

- [ ] Write `modules/secrets/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes
- [ ] Confirm `terraform plan` shows 5 SSM params + 4 random passwords + 1 CMK to create, no destruction (Note per exec-time amendment: 3 random_passwords + 5 SSM params + 1 CMK — `pg-password` SSM value = `aurora-master-password` value; see Task 2.5 body)

---

### Task 2.6: `modules/ecr/`

**Resources:**
- 4 × `aws_ecr_repository` (prefix `ppcrv/`): `api`, `etl`, `web`, `reset`
- `aws_ecr_lifecycle_policy` per repo: keep last 10 images, expire untagged after 7 days
- `aws_ecr_repository_policy` — keep default (account-owned) for now

**Outputs:** `repository_uris` (map of name → URI).

- [ ] Write `modules/ecr/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes

---

### Task 2.7: `modules/aurora/`

**Resources:**
- `aws_rds_cluster_subnet_group` (private subnets)
- `aws_rds_cluster_parameter_group` (family aurora-postgresql16) — log_statement = none, log_min_duration_statement = 1000
- `aws_db_subnet_group` (if needed for instances)
- `aws_rds_cluster` `ppcrv-prod`:
  - engine = `aurora-postgresql`
  - engine_version = `16.14` (confirmed available in ap-southeast-1 via `aws` MCP `rds:DescribeDBEngineVersions`; largest available PG16 build at apply time)
  - master_username = `ppcrv_admin`, master_password = `var.aurora_master_password` (value owned by the `secrets` module — the same value written to `/ppcrv/prod/pg-password`; see Task 2.5 amendment)
  - `serverlessv2_scaling_configuration` { min_capacity = 0.5, max_capacity = 8 }
  - `deletion_protection = true`
  - `skip_final_snapshot = false`, `final_snapshot_identifier = "ppcrv-prod-final"`
  - `backup_retention_period = 7`
  - `storage_encrypted = true`, `kms_key_id` = secrets CMK
  - `db_subnet_group_name` = the cluster subnet group
  - `vpc_security_group_ids` = [aurora_sg]
  - `enabled_cloudwatch_logs_exports = ["postgresql"]`
- `aws_rds_cluster_instance` ×1 (class `db.serverless` for Serverless v2)

**Outputs:** `cluster_endpoint`, `cluster_port` (5432), `db_name` (= "ppcrv").

- [ ] Write `modules/aurora/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes
- [ ] Use `aws` MCP doc-search to confirm Aurora PG 16 version string for ap-southeast-1 before pinning `engine_version`

---

### Task 2.8: `modules/elasticache/`

**Resources:**
- `aws_elasticache_subnet_group` (private subnets)
- `aws_security_group` rule on `redis_sg`: ingress 6379 from `api_sg` (created in vpc module; pass SG IDs as inputs)
- `aws_elasticache_cluster` `ppcrv-prod-redis`:
  - engine = `redis`, engine_version = `7.x` (confirm via `aws` MCP)
  - node_type = `cache.t3.small`
  - num_cache_nodes = 1
  - `subnet_group_name`, `security_group_ids` = [redis_sg]
  - `at_rest_encryption_enabled = true`, `transit_encryption_enabled = false` (the app uses `redis://`, not `rediss://`; if prod requires TLS, set this true and update `REDIS_URL` scheme — flag as a prod-hardening follow-up)

**Outputs:** `cache_node_address` (primary endpoint), `cache_port` (6379).

- [ ] Write `modules/elasticache/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes

---

### Task 2.9: `modules/alb/`

**Resources:**
- `aws_lb` `ppcrv-prod` — internal = false, load_balancer_type = "application", subnets = public, security_groups = [alb_sg], access_logs to S3 (defer S3 bucket creation to A.2 — for now disable access logs or use a small dedicated bucket)
- `aws_lb_target_group` `ppcrv-api-tg` — port 3001, protocol HTTP, vpc_id, targetType = "ip", `deregistration_delay = 120`, health check path `/healthz`, interval 30, healthy threshold 2, unhealthy threshold 3, timeout 5
- `aws_lb_listener` — port 80, protocol HTTP, default_action → forward to TG

**Outputs:** `alb_dns_name`, `target_group_arn`.

- [ ] Write `modules/alb/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes

---

### Task 2.10: `modules/fargate-api/`

**Resources:**
- `aws_ecs_cluster` `ppcrv-prod` — `setting { name = "containerInsights", value = "enabled" }`
- `aws_iam_role` `ppcrv-api-exec` — trust policy for `ecs-tasks.amazonaws.com`, managed policy `AmazonECSTaskExecutionRolePolicy` + inline policy to `ssm:GetParameters` for the `/ppcrv/prod/*` path (KMS decrypt grant)
- `aws_iam_role` `ppcrv-api-task` — trust policy for `ecs-tasks.amazonaws.com`; no managed policies; inline policy minimal (CloudWatch Logs put, nothing else — the app needs no AWS API access at runtime)
- `aws_cloudwatch_log_group` `/ecs/ppcrv-prod-api` — retention 14 days
- `aws_ecs_task_definition` `ppcrv-prod-api`:
  - family = `ppcrv-prod-api`
  - network_mode = "awsvpc"
  - requires_compatibilities = ["FARGATE"]
  - cpu = "512", memory = "1024" (0.5 vCPU, 1 GB — bumpable)
  - **`runtime_platform` { operating_system_family = "LINUX", cpu_architecture = "ARM64" } (exec-time amendment):** Local `docker build` on Apple Silicon produces an arm64 image; AWS Fargate defaults to x86_64, so the container crashes on boot with `exec format error`. Pin the task def to ARM64 so Fargate schedules on Graviton (also slightly cheaper). Same `runtime_platform` block applies to the reset task def.
  - execution_role_arn = exec role
  - task_role_arn = task role
  - container_definitions (JSON):
    - name = "api"
    - image = `${var.ecr_api_uri}:${var.image_tag}`
    - portMappings = [{ containerPort = 3001 }]
    - environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "PGDATABASE", value = "ppcrv" },
        { name = "PGUSER", value = "ppcrv_admin" },
        { name = "PGHOST", value = var.aurora_endpoint },
        { name = "REDIS_URL", value = "redis://${var.redis_endpoint}:6379" },
        { name = "JWT_EXPIRES_IN", value = "24h" }
      ]
    - secrets = [   # <-- ECS "secrets" block, resolves from SSM at task start
        { name = "JWT_SECRET", valueFrom = var.ssm_jwt_arn },
        { name = "PGPASSWORD", valueFrom = var.ssm_pg_password_arn },
        { name = "DEFAULT_ADMIN_USERNAME", valueFrom = var.ssm_default_admin_user_arn },
        { name = "DEFAULT_ADMIN_PASSWORD", valueFrom = var.ssm_default_admin_pass_arn }
      ]
    - logConfiguration = { logDriver = "awslogs", options = { awslogs-group = "...", awslogs-region = "ap-southeast-1", awslogs-stream-prefix = "api" } }
    - healthCheck = { command = ["CMD-SHELL","curl -f http://localhost:3001/healthz || exit 1"], interval = 30, timeout = 5, retries = 3 }
- `aws_ecs_service` `ppcrv-prod-api`:
  - cluster = ppcrv-prod
  - task_definition = the task def ARN
  - desired_count = var.api_desired_count (default 2)
  - launch_type = "FARGATE"
  - `deployment_controller` = ECS (rolling)
  - `deployment_configuration` { maximum_percent = 200, minimum_healthy_percent = 100 }
  - `health_check_grace_period_seconds = 120`
  - network_configuration { subnets = private, security_groups = [api_sg], assign_public_ip = false }
  - load_balancer { target_group_arn, container_name = "api", container_port = 3001 }
  - `enable_execute_command = true` (for `aws ecs execute-command` debugging — disable in hardened prod later)

**Outputs:** `ecs_cluster_name`, `task_definition_arn`, `service_name`.

- [ ] Write `modules/fargate-api/{main,variables,outputs}.tf`
- [ ] `terraform validate` passes
- [ ] Confirm the container_definitions JSON pinpoints the existing app's required env (cross-check with `apps/api/.env.example`: `REDIS_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `DEFAULT_ADMIN_USERNAME`, `DEFAULT_ADMIN_PASSWORD`; plus DB host/user/password which the app expects via `PGHOST/PGDATABASE/PGUSER/PGPASSWORD`)
- [ ] Note: the `/healthz` endpoint is created in Task 2.11 (before the Docker build) — the ALB health check depends on it

---

### Task 2.11: Dockerfile for `apps/api`

**File:** `apps/api/Dockerfile` (new)

Multi-stage build:
1. Builder stage: `node:20-bookworm-slim`, install pnpm@9, copy `package.json`/`pnpm-lock.yaml`/`pnpm-workspace.yaml` from repo root, copy `turbo.json`, `apps/api/package.json`, `apps/web/package.json` (turbo needs all workspace packages' manifests), run `pnpm install --frozen-lockfile`, run `pnpm --filter api build` (produces `apps/api/dist`)
2. Runtime stage: `node:20-bookworm-slim`, copy `node_modules` for production deps + `apps/api/dist`, set `NODE_ENV=production`, `EXPOSE 3001`, `CMD ["node", "dist/main.js"]`

**Cross-check:** read `apps/api/package.json` for the start script + confirm `dist/main.js` is the correct entrypoint (NestJS convention). Confirm `apps/api/src/main.ts` listens on `process.env.PORT || 3001` (the app's default).

**Prerequisite (app code change — do before Docker build):** Create the `/healthz` endpoint if it does not already exist in `apps/api`. The ALB target group health check + ECS container health check both depend on it. Implementation:
- Create a `HealthController` (or add a route to an existing controller) with `@Get('healthz')` returning `{ status: "ok" }` and HTTP 200.
- It must be **unauthenticated** (no JWT required) — add it to the JWT guard's public-route list or use a `@Public()` decorator if one exists. Without this, the ALB health check (which sends no cookie) will get 401 and constantly mark the target as unhealthy → the API never receives traffic.
- Confirm the route is reachable: `curl http://localhost:3001/healthz` returns 200 (run the API locally with `pnpm --filter api dev` first to verify before containerizing).
- This is the **only application code change expected in Phase A** (everything else — DB connection, env wiring, default admin seed — is already prod-ready in the existing source).

- [ ] Verify whether `/healthz` already exists in `apps/api/src` (search controllers); if missing, create the `HealthController` with an unauthenticated `@Get('healthz')` route returning `{ status: "ok" }`
- [ ] Confirm the new route is in the JWT auth guard's public allow-list (so ALB health checks without a cookie get 200, not 401)
- [ ] Test locally: `cd apps/api && pnpm dev`, then `curl http://localhost:3001/healthz` → 200
- [ ] Write `apps/api/Dockerfile`
- [ ] Build locally: `docker build -f apps/api/Dockerfile -t ppcrv-api:test .` from repo root
- [ ] Run: `docker run -p 3001:3001 -e JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))") ppcrv-api:test` → `curl localhost:3001/healthz` returns 200

  **Exec-time note:** the bare `-e JWT_SECRET=...` command above is insufficient — `UsersService.onModuleInit` (`apps/api/src/modules/users/users.service.ts:70`) connects to Postgres at boot to seed the default admin user, so the container crashes with `ECONNREFUSED 127.0.0.1:5432` if no DB is reachable. To smoke-test `/healthz` from the container locally, run a throwaway Postgres on a docker network:
  ```bash
  docker network create ppcrv-testnet
  docker run -d --name ppcrv-pg-test --network ppcrv-testnet \
    -e POSTGRES_USER=ppcrv_admin -e POSTGRES_PASSWORD=testpass -e POSTGRES_DB=ppcrv postgres:16-alpine
  docker run -d --name ppcrv-api-test --network ppcrv-testnet -p 3001:3001 \
    -e JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))") \
    -e PGHOST=ppcrv-pg-test -e PGDATABASE=ppcrv -e PGUSER=ppcrv_admin -e PGPASSWORD=testpass \
    -e DEFAULT_ADMIN_USERNAME=admin -e DEFAULT_ADMIN_PASSWORD=TestAdminPass123 \
    ppcrv-api:test
  curl -s -i http://localhost:3001/healthz   # expect 200 {"status":"ok"}
  docker rm -f ppcrv-api-test ppcrv-pg-test && docker network rm ppcrv-testnet
  ```
  The `/healthz` route itself does not touch the DB — only the boot-time `onModuleInit` hook does. In production, the ECS task pulls `PGHOST`/`PGPASSWORD` (etc.) from SSM at task start, so this is a local-test-only workaround.

---

### Task 2.11b: Add `NEXT_PUBLIC_API_URL` env var support to web app (small code change, unblocks local UI dev against AWS API)

**Why this is a Phase A task, not Slice 2:** this is a small, reversible code change that makes local UI development against the AWS-hosted API possible. Without it, devs can only test the UI against a local API (`pnpm --filter api dev` + `pnpm --filter web dev` in separate terminals). With it, a developer can run just the web app locally and point it at the AWS ALB by setting `NEXT_PUBLIC_API_URL=http://<ALB-DNS>` in `apps/web/.env.local`. This unblocks UI testing long before Slice 2 lands.

**Background:** the web app currently uses hardcoded `/api` relative paths (verified: `getApiBase()` in `apps/web/src/lib/api.ts:64-66` returns `'/api'`; `getApiUrl()` in 5 page files returns `'/api'`; inline consts in `apps/web/src/app/analytics/hooks/use-analytics.ts:6-7` use `/api/analytics` and `/api/contests`; `apps/web/src/app/validate/[precinctId]/page.tsx:68` uses `/api/scan/precinct/...`). These assume the API is on the same origin. There is no `NEXT_PUBLIC_*` env var today.

**Files to modify:**
- `apps/web/src/lib/api.ts` — `getApiBase()` returns `(process.env.NEXT_PUBLIC_API_URL || '') + '/api'`
- `apps/web/src/app/results/page.tsx` — `getApiUrl()` returns `(process.env.NEXT_PUBLIC_API_URL || '') + '/api'`
- `apps/web/src/app/validate/page.tsx` — same
- `apps/web/src/app/compare/page.tsx` — same
- `apps/web/src/app/results/components/selection-panel.tsx` — same
- `apps/web/src/app/analytics/hooks/use-analytics.ts` — hoist `const API_ORIGIN = process.env.NEXT_PUBLIC_API_URL || '';` then `const API = API_ORIGIN + '/api/analytics';` and `const CONTESTS_API = API_ORIGIN + '/api/contests';`
- `apps/web/src/app/validate/[precinctId]/page.tsx:68` — this **client component** (`'use client'`, not server as the brief originally assumed) fetch uses `/api/scan/precinct/...` directly. Pattern: `const API = process.env.NEXT_PUBLIC_API_URL || ''` then `fetch(`${API}/api/scan/precinct/...`)`.
- `apps/web/.env.example` — document `NEXT_PUBLIC_API_URL=http://localhost:3001` (dev default) + comment that production uses the default `/api` (same-origin, set by CloudFront two-origin pattern in Slice 2) + note that the value must be the API ORIGIN (no trailing slash, no `/api`).

**Convention (exec-time amendment — adopted from the original brief's file-#7 pattern):** `NEXT_PUBLIC_API_URL` is treated as the API **ORIGIN** (e.g. `http://localhost:3001`), and `/api` is always appended at the URL-builder layer. This matches the API's controller mount pattern (all controllers use `@Controller('api/...')` explicitly; `main.ts` does NOT call `setGlobalPrefix`). When unset, `''` + `/api` → same-origin relative `/api/...` (no regression). When set to `http://localhost:3001`, helpers produce `http://localhost:3001/api/...` matching real routes. The original brief's `|| '/api'` pattern for files 1-6 was incorrect — it would have produced `http://localhost:3001/auth/login` (missing `/api`) for the documented default value; the ORIGIN convention fixes this. See the task-2.11b report's fix-pass section for details.

**Note on server-side fetches:** `NEXT_PUBLIC_*` env vars are inlined at build time, so setting the env var before `next build` bakes it in. For local dev (`next dev`), it reads at request time. Test both paths.

**Verification:**
- [ ] `cd apps/web && NEXT_PUBLIC_API_URL=http://localhost:3001 pnpm dev` (or set in `.env.local`) → UI loads, fetches hit the local API
- [ ] Without the env var → defaults to `/api`, same-origin behavior preserved (no regression)
- [ ] Run web app locally with `NEXT_PUBLIC_API_URL=http://<ALB-DNS>` once Phase A API is live → UI loads, fetches hit the AWS-hosted API, login works end-to-end
- [ ] `cd apps/web && npx tsc --noEmit` passes

**This is the second of two app code changes in Phase A** (the first is `/healthz` in Task 2.11). All other app behavior is already prod-ready.

---

### Task 2.12: Stub Dockerfiles for `apps/etl` and `apps/web`

Build for Phase A.2 but ECR repos are ready so the IaC references them.

**File:** `apps/etl/Dockerfile` — `python:3.12-slim`, install `duckdb`, `redis`, `psycopg2-binary`, copy `scripts/`, `ENTRYPOINT ["python", "scripts/run_aggregation.py"]`.

**File:** `apps/web/Dockerfile` — multi-stage: builder installs pnpm + builds Next.js with `output: "standalone"`; runtime `node:20-alpine` copies `.next/standalone` + `.next/static`, `EXPOSE 3001`, `CMD ["node", "server.js"]`.

- [ ] Write `apps/etl/Dockerfile` (minimal, builds successfully even if not deployed yet)
- [ ] Write `apps/web/Dockerfile` (minimal)
- [ ] Both `docker build` successfully (no need to push to ECR yet)

---

### Task 2.13: Pre-go-live purge task (`infra/reset/`)

**File:** `infra/reset/index.ts` — Node script:
```ts
// 1. Refuse unless process.env.CONFIRM === 'ppcrv'
// 2. Read PG creds + REDIS_URL + DB snapshot name from env (injected by task def from SSM)
// 3. Call RDS CreateDBSnapshot via AWS SDK (or a small boto3 child_process) - capture pre-purge snapshot
// 4. pg: TRUNCATE users, user_audit_log, parse_history, scan_records RESTART IDENTITY CASCADE
// 5. ioredis: FLUSHDB
// 6. S3: (no-op in Phase A; placeholder for A.2 to empty parquet + csv upload prefixes)
// 7. Print "Re-seed reminder: restart the API service to re-run onModuleInit and seed the default admin from SSM."
// 8. Exit 0
```

**File:** `infra/reset/package.json` — deps: `pg`, `ioredis`, `@aws-sdk/client-rds`.

**File:** `infra/reset/Dockerfile` — `node:20-alpine`, `npm ci --omit=dev`, copy `index.ts` + `package.json`, compile TS or use `tsx`, `ENTRYPOINT ["npx", "tsx", "index.ts"]`.

**Terraform side (`modules/reset-task/` or inline in `fargate-api`):** add `aws_ecs_task_definition` `ppcrv-prod-reset`:
- **Two IAM roles (exec-time amendment — standard ECS pattern):**
  - `reset_exec` (execution role): attaches `AmazonECSTaskExecutionRolePolicy` (so the Fargate agent can pull the ECR image + write CloudWatch logs) + inline policy for `ssm:GetParameters` on the SSM secret ARNs + `kms:Decrypt` on the CMK (so ECS can inject the `secrets` block at task start).
  - `reset` (task role — runtime role the container's AWS SDK calls use): scoped ONLY to `rds:CreateDBClusterSnapshot` on `arn:aws:rds:${var.region}:*:cluster:${local.name_prefix}` + `arn:aws:rds:${var.region}:*:cluster-snapshot:ppcrv-reset-*`. Explicitly NOT granted to the running API role, so a compromised API cannot self-wipe.
- container: image from `ppcrv/reset` ECR repo, env injected from SSM (`PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `REDIS_URL`, `RDS_CLUSTER_IDENTIFIER`), `CONFIRM` is **not** set in the task def — must be supplied via `containerOverrides` at run time
- **Snapshot API (exec-time amendment — verified via `aws` MCP):** Aurora Serverless v2 is a *cluster*, so the pre-purge snapshot uses `CreateDBClusterSnapshotCommand` (boto3: `create_db_cluster_snapshot`) with `{ DBClusterSnapshotIdentifier, DBClusterIdentifier }` — NOT `CreateDBSnapshot` (the instance-snapshot API, which does not accept a cluster identifier on Aurora). Response reads `DBClusterSnapshot.DBClusterSnapshotArn`.

- [ ] Write `infra/reset/index.ts`, `package.json`, `Dockerfile`
- [ ] Build: `docker build -f infra/reset/Dockerfile -t ppcrv-reset:test infra/reset`
- [ ] Add `reset-task` module to Terraform (separate task def + separate IAM role)
- [ ] `terraform validate` passes

---

### Task 2.14: `RESET-RUNBOOK.md`

**File:** `infra/RESET-RUNBOOK.md`

Contents:
- When to run: after dev-team testing is complete, before opening the app to real users.
- Pre-conditions: API service running and healthy; Aurora + Redis reachable from reset task; operator has `aws ecs:RunTask` IAM permission; confirm value (`ppcrv`) noted.
- Steps:
  1. Take a manual Aurora snapshot as belt-and-suspenders (in addition to the script's automatic one): `aws rds create-db-snapshot ...`
  2. Run the reset task:
     ```
     aws ecs run-task \
       --cluster ppcrv-prod \
       --task-definition ppcrv-prod-reset \
       --launch-type FARGATE \
       --network-configuration "awsvpcConfiguration={subnets=[...private...],securityGroups=[...reset_sg...],assignPublicIp=DISABLED}" \
       --overrides 'containerOverrides=[{name="reset",environment=[{name="CONFIRM",value="ppcrv"}]}]'
     ```
  3. Tail CloudWatch Logs `/ecs/ppcrv-prod-reset` to confirm "TRUNCATE OK" + "FLUSHDB OK" + re-seed hint.
  4. Restart the API service to re-trigger `onModuleInit` → re-seeds default admin from SSM:
     ```
     aws ecs update-service --cluster ppcrv-prod --service ppcrv-prod-api --force-new-deployment
     ```
  5. Read the admin password from SSM: `aws ssm get-parameter --name /ppcrv/prod/default-admin-password --with-decryption`
  6. Login as admin at the ALB URL to confirm a fresh DB; change the admin password immediately to a manually-set one (via `/user-management` reset) and rotate the SSM param to match if you want future first-boots to use the new password.
- Audit: `aws cloudtrail lookup-events --lookup-attributes AttributeName=EventName,AttributeValue=RunTask` shows who invoked the purge and when.

- [ ] Write `infra/RESET-RUNBOOK.md`

---

### Task 2.15: `infra/terraform/README.md`

Cover:
- Prereqs (Terraform >= 1.7, AWS CLI v2 with creds, `uv` for MCP, Docker for building images)
- Bootstrap order (state-bootstrap first, then main stack)
- Apply order (ECR → push images → full apply)
- How to update the app (build → push new SHA → bump `image_tag` in tfvars → `terraform apply`)
- How to update infra (edit → plan → apply)
- How to invoke the purge (link to RESET-RUNBOOK.md)
- Phase A.2 deferred items (so the next engineer knows what's missing)

- [ ] Write `infra/terraform/README.md`

---

### 2.16 Apply order (executed from laptop, after all files written)

1. `cd infra/terraform/state-bootstrap && terraform init && terraform apply` → creates S3 state bucket + DynamoDB lock. **Record the bucket name + lock table name** and substitute into `infra/terraform/backend.tf`.
2. `cd infra/terraform && terraform init` (picks up remote backend).
3. `terraform validate` + `terraform plan` — review the plan; confirm no destructive changes against existing AWS resources (account should be empty for these resources).
4. `terraform apply -target=module.ecr` → create the 4 ECR repos only.
5. Authenticate Docker to ECR: `aws ecr get-login-password --region ap-southeast-1 | docker login --username AWS --password-stdin <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com`
6. Build + push API image:
   ```
   docker build -f apps/api/Dockerfile -t <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/api:<git-sha> .
   docker push <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/api:<git-sha>
   ```
7. Build + push reset image similarly to `ppcrv/reset:<git-sha>`.
8. Set `image_tag = "<git-sha>"` in `terraform.tfvars` (copy from `.example`).
9. `terraform apply` (full MVP) — creates VPC, Aurora, Redis, ALB, Fargate API service, SSM secrets. Fargate pulls the API image from ECR; the API's `onModuleInit` creates tables + seeds default admin from SSM-backed strong password.
10. Read the admin password from SSM and store securely: `aws ssm get-parameter --name /ppcrv/prod/default-admin-password --with-decryption --query Parameter.Value --output text`
11. Smoke test: `curl http://<ALB-DNS>/healthz` → expect 200.
12. Login test: `POST http://<ALB-DNS>/api/auth/login` with `admin` + the SSM password → expect `201 Created` + `Set-Cookie: pprcv_token=...` (the cookie name is `pprcv_token` — r-before-c; NOT `jwt=`). Decode the JWT at jwt.io to confirm `role: ADMIN`.

---

### 2.17 Verification before "done"

The agentic checks below verify infrastructure state via CLI and API calls. For console, browser, and operational verification (security posture, application behavior, purgeability, observability, repo hygiene, cost sanity, operator readiness), see the standalone checklist: **`2026-08-10-aws-deployment-phase-a-verification.md`** (companion to this plan). Do not proceed to Phase A.2 until both pass.

**Agentic checks:**
- [ ] `terraform validate` clean
- [ ] `terraform plan` shows no changes after apply (idempotent)
- [ ] API `GET /healthz` returns 200 on ALB DNS
- [ ] Successful admin login against AWS-hosted API
- [ ] Aurora + Redis have **no public endpoint** (confirmed via SG + `aws ec2 describe-security-groups`); reachable only from API task SG
- [ ] CloudWatch log group `/ecs/ppcrv-prod-api` streaming API logs
- [ ] Reset task **fails** when `CONFIRM` is unset/incorrect (tested once during setup)
- [ ] Reset task **succeeds** when `CONFIRM=ppcrv` (tested once during setup — DB was empty so TRUNCATE is a no-op, FLUSHDB no-op)
- [ ] Aurora: `deletion_protection=true`, `backup_retention_period=7`, `storage_encrypted=true` (verify via `aws rds describe-db-clusters`)
- [ ] SSM params: all `SecureString` + KMS-encrypted (verify via `aws ssm describe-parameters`)
- [ ] ECR image scan: no HIGH/CRITICAL findings on the API image. **Note (exec-time):** the live scan at `4b0da0a` returned 5 CRITICAL + 20 HIGH + 16 MEDIUM + 4 LOW findings — typical for the un-hardened `node:20-bookworm-slim` base. Accepted risk for Phase A (ALB is the only public entry point; admin password is SSM-generated). **Revisit and fix if time allows** — options: (a) switch the runtime base to a slimmer/distroless image, (b) pin package versions, (c) add SCA to the deploy flow. Full hardening deferred to Phase A.2 slice 4 (HA / hardening).
- [ ] Provisional cost estimate confirmed: Aurora 0.5 ACU (~$15/mo) + Redis t3.small (~$15) + Fargate 2×0.5vCPU/1GB (~$10) + NAT GW (~$16) + ALB (~$16) + ECR+S3 state (~$1) ≈ **~$73/mo idle** (above docs/v3 ~$790/yr target due to Aurora min 0.5 + NAT GW; accepted trade-off)

**Engineer sign-off checklist:** `2026-08-10-aws-deployment-phase-a-verification.md`

---

## Phase A.2 (explicitly deferred — out of scope for this plan)

### When Phase A.2 is triggered

Phase A.2 executes after Phase A verification passes (see `2026-08-10-aws-deployment-phase-a-verification.md`), within the 3-month production lifetime. Slices are pulled in on-demand as functional needs arise, not in one big-bang apply. All of the following must be true before any A.2 work begins:

1. **Phase A is live and verified** — the MVP stack (VPC, ALB, Fargate API, Aurora, ElastiCache, SSM, CloudWatch logs) is deployed, the API serves `/healthz` on the ALB DNS, and admin login works against AWS-hosted Aurora.
2. **Phase A has been exercised end-to-end** — at least one app update (build → push new SHA → `terraform apply` rolling swap) and one purge have successfully run, so the update + reset mechanics are trusted before layering more on top.
3. **A specific functional need appears** — each A.2 item below is pulled in when its triggering need arises (see the sequencing table).

### A.2 sequencing recommendation

A.2 is sliced into independent tranches pulled in on-demand, not done in one big-bang apply. Each tranche is a small Terraform delta applied from the laptop (same workflow as Phase A — no pipeline required).

| Tranche | Items | Trigger condition |
|---|---|---|
| **A.2 slice 1: UI hosting (no GoDaddy needed)** | CloudFront two-origin pattern (S3 static UI + ALB API behind one domain) + WAF. Uses CloudFront's default `*.cloudfront.net` domain with built-in HTTPS — no ACM cert needed. ALB becomes internal. | After Phase A verification. The full app (UI + API + login) is testable at `https://dxxxxx.cloudfront.net/` immediately. No GoDaddy or custom domain required — this is the first A.2 slice. |
| **A.2 slice 2: Custom domain (requires GoDaddy)** | One ACM cert in `us-east-1` for the custom domain (CloudFront is a global service, requires us-east-1) + attach to the existing CloudFront distribution's viewer certificate + GoDaddy CNAME pointing the custom domain at the `*.cloudfront.net` domain. No ALB cert needed — CloudFront → ALB origin stays HTTP. | When GoDaddy access is obtained and you want a custom domain (e.g., `ppcrv.org`) instead of the `*.cloudfront.net` URL. Deferred until GoDaddy access is available. |
| **A.2 slice 3: ETL pipeline** | ETL Fargate task + Lambda S3-upload trigger (LPUSH to Redis queue) + SNS + SQS (durable DLQ + alerts) + Athena + Redis rebuild script | When CSV upload/processing is needed (the upload → trigger → ETL → Redis metrics flow from docs/v3). |
| **A.2 slice 4: HA / hardening** | Redis multi-AZ (replication group, auto-failover) + CloudWatch alarms (CPU, 5xx, Redis evictions, Aurora connections) + Secrets Manager auto-rotation + S3 access logs for ALB + TLS for Redis (`rediss://` + `transit_encryption_enabled = true`) + DB schema migration framework | When traffic/SLA demands true HA, or before destructive schema changes are introduced. |

### Full A.2 item list (grouped by tranche)

**Slice 1 — UI hosting (CloudFront two-origin pattern, no GoDaddy needed):**

**Architecture:** CloudFront as the single public entry point with **two origins + two cache behaviors**:
- **Origin 1:** S3 bucket hosting the Next.js static export (`output: "export"` in `next.config.js`)
- **Origin 2:** the Phase A ALB (API) — becomes **internal** (not public)
- **Cache behavior `path pattern /api/*`** → Origin 2 (ALB), caching disabled, all HTTP methods allowed, forward all headers (so the JWT cookie reaches the API)
- **Default cache behavior `*`** → Origin 1 (S3), long TTL for static assets
- **Viewer certificate:** `cloudfront_default_certificate = true` — CloudFront's built-in SSL cert for the `*.cloudfront.net` domain. HTTPS works out of the box. No ACM cert needed for this slice. (Slice 2 adds a custom-domain cert when GoDaddy access arrives.)

**Access immediately after apply:** the full app (UI + API + login + cookies) is testable at `https://dxxxxx.cloudfront.net/` — no GoDaddy, no custom domain, no ACM cert. This is the primary testing URL until Slice 2 (custom domain) is added.

**Why this design:** the web app uses hardcoded `/api` relative paths (verified: `getApiBase()` in `apps/web/src/lib/api.ts:64-66` returns `'/api'`; `getApiUrl()` in 5 page files returns `'/api'`). These assume the API is on the **same origin** as the web app. CloudFront's two-origin pattern serves UI + API from one domain, so the existing hardcoded `/api` paths work with **zero web app code changes**.

**What this rules out:**
- Pure S3 static hosting without CloudFront path routing (UI origin ≠ API origin → `/api` fetches 404)
- Next.js server-side proxy (requires a Node.js process, not static export)
- CORS + cross-origin API (would need `NEXT_PUBLIC_API_URL` env + CORS config on the API + SameSite cookie adjustments)

**Cookie security (no change needed):** the JWT cookie's `secure` flag is driven by `NODE_ENV === 'production'` (`apps/api/src/modules/auth/auth.service.ts:27`). Phase A already sets `NODE_ENV=production`, so the cookie is already `Secure=true` from day one. CloudFront's `*.cloudfront.net` default domain is HTTPS, so `Secure` cookies work immediately. When Slice 2 adds a custom domain, cookies continue to work without any code change.

**Terraform additions (new module `modules/cloudfront-s3-web/`):**
- `aws_s3_bucket` for static UI (public-read or OAC — Origin Access Control recommended)
- `aws_cloudfront_origin_access_control` for S3
- `aws_cloudfront_distribution` with two origins (S3 + ALB) + two cache behaviors (`/api/*` → ALB, `*` → S3), `viewer_certificate { cloudfront_default_certificate = true }` (Slice 1; upgraded to ACM cert in Slice 2)
- `aws_cloudfront_cache_policy` for API (caching disabled, all headers forwarded)
- `aws_waf_web_acl` attached to CloudFront (DDoS + rate limiting)
- Modify the Phase A ALB to **internal** (not public) — CloudFront becomes the only public entry point. (The ALB's public listener + SG from Phase A are updated to internal; this is a small `terraform apply` delta.)

**Web app build:** Slice 1's mainline build path is `next build && next export` → `aws s3 sync .next/out` to the bucket (static export, no container). The `apps/web/Dockerfile` stub from Task 2.12 is **not used** in Slice 1's mainline — it exists only as an interim option for deploying the web app to Fargate (skipped if Slice 1 goes live first, which is the default).

**Web update runbook (Slice 1 mainline — manual laptop procedure, ~2-5 min per update):**

Every UI change is deployed with the same 3 commands. No Terraform, no Docker, no ECR — the infrastructure (S3 bucket + CloudFront distribution) is already in place from Slice 1's initial apply; a UI-only update never touches it.

1. **Build the static export** (this step bakes in any `NEXT_PUBLIC_*` env vars — export inlines them at build time):
   ```bash
   cd apps/web && next build && next export   # produces .next/out
   ```
2. **Sync to the UI bucket** (S3 bucket name from the Slice 1 Terraform outputs, e.g. `ppcrv-ui-<account>-ap-southeast-1`):
   ```bash
   aws s3 sync .next/out s3://<ui-bucket>/ --delete   # --delete mirrors the local tree (removes stale files)
   ```
3. **Purge the CloudFront edge cache** (the default `*` cache behavior has a long TTL — without an invalidation, stale assets survive for the TTL):
   ```bash
   aws cloudfront create-invalidation --distribution-id <distribution-id> --paths "/*"
   ```

**Verification after every update:** `curl -I https://dxxxxx.cloudfront.net/` → 200, and a hard-refresh of the UI in the browser (or a private window) confirms the new build.

**Web rollback:** re-run steps 1-3 against the previously-released commit: `git stash`/`git checkout <last-good-sha>` → rebuild + resync + invalidate (all three steps again — `--delete` makes the sync idempotent against the old tree). Roughly the same 2-5 minutes; the old build is not preserved in S3 as a version, so keep the last-good commit reachable in git.

**Interaction with API updates:** CloudFront's `/api/*` behavior forwards straight to the ALB, so an API change needs no web redeploy and a UI change needs no API redeploy. When both change, run the two procedures independently in any order. (API update procedure: build → push new SHA → bump `image_tag` in tfvars → `terraform apply`, per the Phase A update runbook in Section 2.16.)

**Note for task planning:** this runbook becomes a checklist task inside Slice 1's task list (write the runbook as `docs/runbooks/web-update.md`, keep the live bucket name + distribution ID there — both are Terraform outputs, never hardcode them in the plan).

**Upgrade path to Slice 2 (custom domain):** when GoDaddy access is obtained, request one ACM cert in `us-east-1` for the custom domain, attach it to this same CloudFront distribution's `viewer_certificate` block, and add a GoDaddy CNAME pointing the custom domain at `dxxxxx.cloudfront.net`. The `*.cloudfront.net` domain remains as a fallback. See Slice 2 below.

**Cost:** S3 + CloudFront for the UI ≈ $1–3/mo at expected traffic (replacing the ~$10/mo a second Fargate task would cost). CloudFront's 1 TB/year free tier likely covers the whole 3-month traffic. No ACM cert cost (CloudFront's default cert is free).

**Slice 2 — Custom domain (requires GoDaddy access; attaches to the CloudFront distribution from Slice 1):**

> **Approach:** Pattern A — keep DNS hosting at GoDaddy. Request ONE ACM cert in `us-east-1` for the custom domain, attach it to the CloudFront distribution's viewer certificate (created in Slice 1 with `cloudfront_default_certificate = true`, now upgraded to `acm_certificate_arn = <arn>`). GoDaddy CNAME points the custom domain at the CloudFront domain (`dxxxxx.cloudfront.net`). No ALB cert needed — CloudFront → ALB origin stays HTTP.
>
> **Why only one cert and why us-east-1:** CloudFront is a global AWS service (not region-scoped). ACM certs for CloudFront's viewer certificate MUST live in `us-east-1` — this is an AWS platform constraint, not a deploy-region choice. The project living in `ap-southeast-1` is irrelevant to CloudFront's cert location. The ALB (origin) does not need a cert because CloudFront → ALB traffic stays HTTP within the AWS network.
>
> **Why Pattern A:** the application has a maximum production lifetime of ~3 months. Pattern A avoids the nameserver-cutover risk (email outage), the Route53 hosted-zone cost, and the zone-recreation effort — all of which are long-term benefits that won't be used in a 3-month window. The only trade-off is that DNS records are manual (not Terraform-managed), which is trivial for a single cert + one CNAME over 3 months.

**Pre-requisites to gather from GoDaddy before starting:**
1. Exact domain name (e.g., `ppcrv.org`)
2. GoDaddy account access to edit DNS records on the domain (DNS Management panel — not Nameservers; you are NOT changing nameservers)
3. Canonical hostname decision — recommend using `www.ppcrv.org` (or similar subdomain) as canonical because GoDaddy's DNS panel supports CNAME on subdomains natively; the apex (`ppcrv.org`) cannot be a CNAME in legacy DNS, so for the apex use GoDaddy's domain-forwarding/redirect to `www` (or just use `www` as the only public URL from day 1 — simplest)

You do **not** need (with Pattern A):
- GoDaddy nameserver access (you keep DNS at GoDaddy)
- EPP/auth code (no registrar transfer)
- A full GoDaddy zone export (no NS cutover → no MX/TXT risk → email untouched)
- Any Route53 hosted zone

**Terraform additions (modify `modules/cloudfront-s3-web/` from Slice 1):**
- Add `aws_acm_certificate` in `us-east-1` for the canonical hostname (e.g., `www.ppcrv.org`) + SubjectAlternativeNames (e.g., `ppcrv.org` if both should be protected) — `validation_method = "DNS"`. Requires a separate provider block: `provider "aws" { alias = "us-east-1", region = "us-east-1" }` so the cert is created in the right region.
- Add `aws_acm_certificate_validation` (awaits cert reaching `ISSUED` once GoDaddy validation CNAMEs are in place)
- Modify `aws_cloudfront_distribution`: change `viewer_certificate` block from `cloudfront_default_certificate = true` (Slice 1) to `acm_certificate_arn = aws_acm_certificate_validation.this.certificate_arn, ssl_minimum_protocol_version = "TLSv1.2_2021"`. Add the custom domain to `aliases` (e.g., `["www.ppcrv.org", "ppcrv.org"]`).

**Manual steps in GoDaddy (one-time, NOT Terraform-managed):**
1. After `terraform apply` for the ACM cert, ACM outputs 2 DNS validation CNAME records (name + value). Log into GoDaddy DNS Management and add both as CNAME records.
2. Once the cert status reaches `ISSUED` (check via `aws acm describe-certificate` or the Terraform `validation` resource completes), add a CNAME record in GoDaddy for the canonical hostname (e.g., `www`) pointing at the **CloudFront domain** (`dxxxxx.cloudfront.net` — from Slice 1).
3. (Optional) For the apex `ppcrv.org`, use GoDaddy's domain-forwarding to redirect to `www.ppcrv.org` (301 permanent).

**Verification:**
- `aws acm describe-certificate --certificate-arn <arn> --query Certificate.Status` → `ISSUED`
- `curl https://<www-hostname>/healthz` → 200 (custom domain + HTTPS working)
- `curl -I https://dxxxxx.cloudfront.net/` → still works (default domain preserved as fallback)

**Rollback:** remove the GoDaddy CNAME records (manual, 2 minutes) + `terraform destroy -target=module.cloudfront-s3-web.aws_acm_certificate` + revert the CloudFront `viewer_certificate` block to `cloudfront_default_certificate = true`. The `*.cloudfront.net` default domain resumes as the sole access point. No email impact, no nameserver change.

**Cost:** ACM certs are free. Pattern A adds $0 to the AWS bill (just the GoDaddy domain you already own).

**Slice 3 — ETL pipeline:**
- ETL Fargate task (the `apps/etl` Dockerfile stub exists; ECR repo ready)
- Lambda S3-upload trigger (LPUSH to Redis job queue)
- SNS + SQS (durable dead-letter + alerts)
- Athena + Redis rebuild script

**Slice 4 — HA / hardening:**
- Redis multi-AZ (replication group, auto-failover) — deferred per decision
- CloudWatch alarms (CPU, 5xx, Redis evictions, Aurora connections)
- Secrets Manager automatic rotation (SSM has no native rotation; move to Secrets Manager if/when rotation required)
- S3 access logs for ALB
- DB schema migration framework (replace auto-`IF NOT EXISTS` DDL with a dedicated migration step before any destructive schema change is introduced)
- TLS for Redis (`rediss://` + `transit_encryption_enabled = true`) for prod hardening

---

## Rollback & Recovery

This is a **production-only stack with no staging** — recoverability is the safety net. The plan has rollback controls at every layer, from a single bad config line to a full teardown. **Always use the smallest rollback that fixes the problem.**

### Operator discipline (run before every change)

Treat every Phase A change as:

1. `git commit` the Terraform change first (so `git revert` is always available)
2. `terraform plan` — read it, don't skim
3. If the change **touches Aurora**: take a manual snapshot before `apply`
4. `terraform apply`
5. Smoke test `/healthz` + login within 5 minutes
6. If broken: re-apply prior `image_tag` (fast path) or `git revert && terraform apply` (full path)

This gives a recoverable failure at every step without needing a staging environment — at the cost of operator discipline.

### Rollback layers (smallest to largest)

#### Layer 1 — Bad Terraform config (infra change gone wrong)

- **Remote state in S3 is versioned** — the `state-bootstrap` module enables S3 versioning. Every `terraform apply` writes a new state version; a corrupt state file can be rolled back by restoring a prior S3 object version in the bucket.
- **Config rollback:** `git revert` the Terraform commit → `terraform apply` → resources converge back to the prior config. Terraform is declarative; re-applying old config converges state back to it.
- **DynamoDB lock** prevents two operators applying simultaneously (state corruption from concurrent edits).

#### Layer 2 — Bad app deploy (image regression, crash loop, broken login)

- **ECS retains all prior task definition revisions** — they're never deleted by AWS. Rollback = re-apply the prior `image_tag` in `terraform.tfvars` → `terraform apply` (triggers a rolling redeploy, zero-downtime).
- **Faster path (no Terraform):**
  ```
  aws ecs update-service \
    --cluster ppcrv-prod \
    --service ppcrv-prod-api \
    --task-definition <OLD-TASK-DEF-ARN>
  ```
  Points the service back at the prior revision immediately; then update `terraform.tfvars` to match.
- **Images are git-SHA-tagged** (no `:latest`), so the old image is guaranteed still in ECR (lifecycle policy keeps last 10).
- `minimum_healthy_percent=100, maximum_percent=200` means new tasks must pass the ALB `/healthz` check before old tasks drain — a bad image that fails healthchecks **never receives traffic**; ECS stops the deploy and old tasks keep serving.

#### Layer 3 — Data corruption / accidental delete (DB content issue)

- **Aurora automated backups:** `backup_retention_period=7` days — restore to any point in the last 7 days:
  ```
  aws rds restore-db-cluster-to-point-in-time \
    --source-db-cluster-identifier ppcrv-prod \
    --db-cluster-identifier ppcrv-prod-restored \
    --restore-to-time 2026-08-10T12:00:00Z
  ```
- **Pre-destructive manual snapshot:** the runbook requires `aws rds create-db-snapshot` before any risky op (including the purge) — that snapshot is the immediate fallback.
- **`deletion_protection=true`** on the Aurora cluster — a stray `terraform destroy` does NOT delete the DB; Terraform errors out instead. You can't accidentally Terraform-delete prod data.
- **`skip_final_snapshot=false`** — even a deliberate `terraform destroy` takes a final snapshot before deleting.

#### Layer 4 — Bad config pushed to SSM secrets (e.g., rotated password breaks login)

- **SSM Parameter Store keeps history:**
  ```
  aws ssm get-parameter-history --name /ppcrv/prod/jwt-secret
  ```
  Lists every version; restore the prior value with `put-parameter` at the old value.
- The random passwords are generated **once** at first apply; `lifecycle { ignore_changes }` on the SSM parameter prevents Terraform from overwriting a manually-rotated password later.

#### Layer 5 — Reset task ran by mistake (purge fired when it shouldn't have)

- The reset task **takes an Aurora snapshot before truncating** — restore from that snapshot:
  ```
  aws rds restore-db-cluster-from-snapshot \
    --db-cluster-identifier ppcrv-prod \
    --snapshot-identifier ppcrv-reset-<timestamp>
  ```
- `CONFIRM=ppcrv` gate prevents accidental runs (no other env value triggers it).
- **CloudTrail** records who invoked `RunTask` — full audit trail.

#### Layer 6 — Redis data loss (single-node restart / flush)

- Redis is a **cache**, not a source of truth — all Redis data is reproducible from Aurora + S3 Parquet via the rebuild script (A.2) or the existing `apps/api/scripts/seed-redis.ts` script. A Redis flush is recoverable; it does NOT touch Aurora.
- This is why Redis is single-node-safe for Phase A: losing it degrades performance, not durability.

#### Layer 7 — Total rebuild from scratch ("start over")

Two sub-flavors depending on whether the data should survive.

**7a. Infra is wrong but keep the data:**

1. `git revert` the Terraform commits that introduced the problem
2. `terraform plan` — review it shows resources returning to good state
3. `terraform apply` — converges infra back without touching Aurora (deletion protection blocks any would-be DB deletion anyway)

**7b. Nuke everything and rebuild clean (nuclear option, preserves data):**

1. Take a final Aurora snapshot:
   ```
   aws rds create-db-snapshot \
     --db-cluster-identifier ppcrv-prod \
     --db-snapshot-identifier ppcrv-final-<date>
   ```
2. Temporarily disable deletion protection:
   ```
   aws rds modify-db-cluster \
     --db-cluster-identifier ppcrv-prod \
     --no-deletion-protection
   ```
3. `cd infra/terraform && terraform destroy` — destroys all infra EXCEPT the snapshot (which is retained)
4. Re-apply from scratch: `terraform apply`
5. Restore data:
   ```
   aws rds restore-db-cluster-from-snapshot \
     --db-cluster-identifier ppcrv-prod \
     --snapshot-identifier ppcrv-final-<date>
   ```
6. Re-deploy app image: `terraform apply` (with the `image_tag` of a known-good image still in ECR)

This gives a true "revert all changes and start over" path while **preserving the data** (the one thing you can't recreate).

### Why this is safe for prod-only

- **Three independent restore paths for the DB** (automated backups, manual snapshots, final snapshot on destroy) — you'd have to defeat all three to lose data.
- **Two independent rollback paths for bad app deploys** (Terraform re-apply + direct ECS task-def swap).
- **Every destructive action is gated:** deletion protection on Aurora, `CONFIRM` env on reset task, manual snapshot before purges, image-tag pinning so `:latest` can never surprise you.

---

## Phase B (deferred until Phase A is working)

- CI/CD pipeline (GitHub Actions): `terraform plan` on PR, `terraform apply` on merge to main
- Approval gates (manual approval before apply to prod)
- PR-gated deploys with status checks
- Automated rollback (re-apply previous `image_tag` on health-check failure)
- Drift detection (`terraform plan` scheduled daily, alert on drift)

---

## Phase B.0 — Build & push automation (lightweight CI, no auto-apply)

**Trigger condition:** Activated after Phase A verification passes (`2026-08-10-aws-deployment-phase-a-verification.md` all green) AND the team confirms weekly+ deploy cadence is real. Not required for go-live — Phase A's manual flow works indefinitely.

**What this phase automates:** The docker `build` + `push` to ECR on every merge to `master`. Eliminates the most repetitive, error-prone step of the manual workflow.

**What stays manual (intentionally):** `terraform plan` review and `terraform apply`. This is the prod-only safety gate — a bad merge should never reach prod without an engineer reviewing the plan. Auto-apply is deferred to full Phase B.

**Why Phase B.0 and not full Phase B:** PR review is already in the team's flow, so the code reaching `master` is already reviewed. Phase B.0 automates the safe, mechanical part (build+push) while preserving the apply gate. Full Phase B adds plan-on-PR + apply-on-merge with approval gates — worthwhile but heavier setup than the 3-month window justifies.

### Workflow design

**File:** `.github/workflows/build-and-push-api.yml` (new)

**Trigger:** `push` to `master` when `apps/api/**` or `apps/api/Dockerfile` changes. (Optional: also trigger on `infra/reset/**` changes to build the reset image — same pattern, separate job or separate workflow file.)

**Steps:**
1. Checkout code
2. Configure AWS credentials — see "Auth approach" below
3. `aws ecr get-login-password --region ap-southeast-1 | docker login --username AWS --password-stdin <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com`
4. `docker build -f apps/api/Dockerfile -t <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/api:${{ github.sha }} .`
5. `docker push <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv/api:${{ github.sha }}`
6. (Optional) Run ECR image scan: `aws ecr start-image-scan ...` + fail workflow if HIGH/CRITICAL findings
7. Post the new SHA to the workflow run summary + optionally to a Slack/Teams channel via webhook

**What this does NOT do:** bump `terraform.tfvars`, commit back to the repo, run `terraform apply`, or modify any AWS resource beyond pushing an image to ECR. Safe by construction.

### Auth approach (decision needed — see open question below)

Two paths, pick one based on OIDC comfort level:

**Path A — Long-lived AWS access key in GitHub Secrets (simpler, less secure):**
- Create an IAM user `github-actions-push` in the PPCRV account
- Attach a scoped policy: only `ecr:PutImage`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:BatchCheckLayerAvailability`, `ecr:GetAuthorizationToken`, (optional) `ecr:StartImageScan`, `ecr:DescribeImages` on the `ppcrv/api` ECR repo only (use ARN conditions to scope — not account-wide)
- Add access key ID + secret as GitHub repo secrets (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`)
- Configure the workflow to use `aws-actions/configure-aws-credentials@v4` with those secrets
- **Risk:** a long-lived key in GitHub. Rotate quarterly. Delete at end of 3-month window.

**Path B — GitHub OIDC into an IAM role (recommended, more secure):**
- Create an IAM role `github-actions-push` in the PPCRV account with the same scoped ECR policy as Path A
- Trust policy: `sts:AssumeRoleWithWebIdentity` with the GitHub OIDC provider ARN + condition `token.actions.githubusercontent.com:sub: "repo:<org>/<repo>:ref:refs/heads/master"` (so only the repo's master branch can assume it)
- Add the role ARN as a GitHub repo secret `AWS_DEPLOY_ROLE_ARN`
- Configure the workflow: `aws-actions/configure-aws-credentials@v4` with `role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}`, `aws-region: ap-southeast-1`
- **No long-lived keys.** Short-lived session credentials via OIDC. **This is the best practice and the standard for Phase B.**

**Recommendation:** Path B. OIDC setup is ~15 minutes of one-time admin work and avoids the long-lived-key risk entirely. Since the team will likely graduate to full Phase B anyway (which uses OIDC), doing it now is not wasted effort. But Path A is acceptable if OIDC feels daunting — the policy is scoped to ECR push only, so worst-case a leaked key can push a bad image but can't touch prod resources.

### Deploy workflow after B.0 is live

1. Developer opens PR → team reviews → merge to `master`
2. GitHub Actions automatically builds + pushes image `<git-sha>` to ECR (~3–5 min)
3. Engineer who merged (or on-call) runs locally:
   ```bash
   bash infra/terraform/scripts/check-account.sh
   cd infra/terraform
   # edit terraform.tfvars: image_tag = "<new-git-sha>"
   terraform plan    # review
   terraform apply   # rolling deploy
   curl http://<ALB-DNS>/healthz
   ```
4. If broken: rollback per the Rollback & Recovery section (re-apply prior SHA, or `aws ecs update-service --task-definition <OLD-ARN>`)

### Extensions (optional, within B.0 scope)

- **Build other images similarly:** separate workflow (or separate job) for `apps/web` (when Slice 2 lands) and `infra/reset` (whenever the purge script changes). Same ECR-scoped policy — add the `ppcrv/web` and `ppcrv/reset` repo ARNs to the same role's policy.
- **Slack/Teams notification on successful push:** webhook with the SHA + ECR URI — gives the team visibility that "the image is ready to deploy."
- **Image scan gate:** fail the workflow if ECR scan finds HIGH/CRITICAL vulnerabilities — prevents deploying a known-vulnerable image. Adds ~2 min per build.
- **PR-status job:** for a `pull_request` event, build the image but tag as `pr-<number>` and don't push to the main `ppcrv/api` repo (or push to a separate `ppcrv/api-pr` repo). Lets the team verify the build passes before merge. Light version of "Phase B plan-on-PR."

### Graduating to full Phase B

When Phase A + B.0 are stable and the 3-month window is approaching its end (or if extended), full Phase B adds:
- `terraform plan` runs on PR open, posts plan output as a PR comment
- Human approval gate (GitHub Environment with required reviewers)
- `terraform apply` runs on merge to `master` after approval
- Drift detection (daily scheduled `terraform plan`)
- Automated rollback on health-check failure

Until then, B.0 + manual apply is the workflow.

### Cost

- GitHub Actions minutes: free for public repos, 2,000 min/month free for private repos (a single build ≈ 3–5 min, so weekly+ deploys ≈ 20–30 min/month — well within free tier)
- ECR storage: each image ~300 MB × 10 retained = ~3 GB = ~$0.09/mo (already in Phase A estimate)
- No additional AWS compute cost (workflow runs on GitHub-hosted runners)

### Open questions to decide before implementing B.0

- [ ] Auth path: **Path B (OIDC, recommended)** vs Path A (long-lived key in GitHub Secrets)?
- [ ] Image scan gate: include or skip?
- [ ] Slack/Teams notification: include or skip?
- [ ] Extend to build reset image (`infra/reset`) on its changes, or keep B.0 API-only for now?

---

## Risks (prod-only, no staging)

| Risk | Mitigation in this plan |
|---|---|
| No staging safety net | Mandatory `terraform plan` review before every apply; Aurora manual snapshot before destructive ops; image-tag-based rollback (re-apply prior tag); long ECS `deregistration_delay` (120s) so bad deploys drain cleanly |
| Redis single-node = SPOF | Accepted for MVP per decision; restart blips on modify; multi-AZ deferred to A.2 |
| Aurora scale-to-zero cold start | `min_capacity = 0.5` keeps it warm (accepted cost) |
| Local laptop state loss | **Mitigated**: remote state in S3 + DynamoDB lock from day 1 |
| Bad deploy with no quick rollback | ECS retains prior task def revisions; rollback = bump `image_tag` back + `terraform apply` (or `aws ecs update-service --force-new-deployment` with old task def ARN) |
| Compromised API self-wipes data | Reset task uses a **separate IAM role** not granted to the running API task role |
| Auto-DDL in runtime path | Fine for Phase A (idempotent `IF NOT EXISTS`); recommend dedicated migration step **before** any destructive schema change is added later |
| Terraform state bucket is itself stateful | `state-bootstrap` stack uses its own local state; documented in README; bucket has versioning + lifecycle so a deleted file is recoverable |

---

## Per-task verification commands (reference)

- `terraform validate` — run after every module write
- `terraform fmt -check` — run before commit
- `terraform plan` — review before every apply
- `docker build` — run after every Dockerfile write
- `cd apps/api && npx tsc --noEmit` — confirm app still typechecks (no app code change expected in this plan, but run defensively)
- `aws ecs execute-command` into a running task for live debugging (only if `enable_execute_command = true`)

---

## Open items to confirm at apply time (not blocking the plan, but to verify during execution)

1. **`/healthz` endpoint in apps/api** — handled explicitly in Task 2.11 as a prerequisite before the Docker build (create `HealthController` with unauthenticated `@Get('healthz')` returning `{ status: "ok" }`; add to JWT guard's public allow-list). No longer an "open" item — flagged here only for visibility.
2. **Aurora PostgreSQL 16 exact version string** in ap-southeast-1 — confirm via `aws` MCP doc-search before pinning `engine_version`.
3. **Redis engine version** — confirm `7.x` supported for `cache.t3.small` in ap-southeast-1.
4. **ALB access logs** — need a small S3 bucket (deferred S3 creation to A.2); for Phase A either disable access logs or create a tiny dedicated bucket in `state-bootstrap`.

---

## How to implement this plan (for the executing agent)

Use superpowers:subagent-driven-development. Tasks 1.1 → 1.4 (Part 1) are sequential and quick. Tasks 2.2 → 2.15 can be split across subagents by module (each module is independent given the variables/outputs contract), but the apply order in 2.16 must be run sequentially on the laptop. Verification 2.17 must pass before claiming "done".

Two application code changes are expected in Phase A: (1) the `/healthz` endpoint (Task 2.11 prerequisite — create `HealthController` with an unauthenticated `@Get('healthz')` route), and (2) `NEXT_PUBLIC_API_URL` env var support in the web app (Task 2.11b — unblocks local UI dev against the AWS-hosted API). All other app behavior (DB connection, env wiring, default admin seed) is already prod-ready in the existing source.