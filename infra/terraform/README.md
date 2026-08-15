# PPCRV Phase A — Terraform

AWS production environment (NestJS API + Docker images) for the PPCRV revamp app.
Phase A is **production-only** (no staging), deployed from a laptop — no CI/CD
pipeline. Region: `ap-southeast-1`. See `docs/superpowers/plans/2026-08-10-aws-deployment-phase-a.md` for the full design and the companion checklist `2026-08-10-aws-deployment-phase-a-verification.md`.

## Architecture (Phase A MVP)

```
VPC (public + private subnets, NAT GW)
  └─ public ALB (port 80 -> /healthz 200) ── Fargate API task (NestJS)
                                                ├─ Aurora Serverless v2 Postgres (private)
                                                └─ ElastiCache Redis single-node (private)

Secrets: KMS CMK + SSM SecureString (/ppcrv/prod/*) ── ECS injects at task start
```

A separate one-shot ECS reset task (own role) performs the pre-go-live purge —
see `infra/RESET-RUNBOOK.md`.

## Prereqs

- **Terraform** >= 1.7
- **AWS CLI v2** with the `ppcrv-prod` profile configured (see "Setup for new developers")
- **Docker** for building images pushed to ECR
- **uv** (`brew install uv`) — provides `uvx`, used by the `aws` MCP server (for AWS docs search via OpenCode; not required for terraform apply)

## Repo layout

```
infra/terraform/
  state-bootstrap/      # one-shot mini-stack: S3 state bucket + DynamoDB lock (run once)
  versions.tf          # terraform + provider pins (aws ~> 5.0, random ~> 3.6)
  backend.tf           # partial S3 backend — actual values supplied via scripts/init-backend.sh
  variables.tf         # region, project, env, image_tag, ACU sizing, redis node type, ...
  main.tf              # module composition (vpc, secrets, ecr, aurora, elasticache, alb, fargate-api)
  outputs.tf           # ALB DNS, ALB access-logs bucket, ECR URIs, Aurora endpoint, Aurora Query Editor secret ARN, Redis endpoint, reset task ARN, cluster name, private subnet IDs, reset SG
  terraform.tfvars.example
  scripts/
    check-account.sh   # pre-apply guard: aborts if active AWS account != $PPCRV_ACCOUNT_ID
    init-backend.sh    # derives state bucket from the active account + runs `terraform init`
  modules/
    vpc/ ecr/ secrets/ aurora/ elasticache/ alb/ fargate-api/
infra/reset/           # the pre-go-live purge ECS task (Node script + Dockerfile)
infra/RESET-RUNBOOK.md
```

No AWS account ID is hardcoded anywhere — it is derived at `terraform init`
time from the active profile (`scripts/init-backend.sh` reads
`aws_caller_identity`) and verified at `terraform apply` time
(`scripts/check-account.sh` compares against `$PPCRV_ACCOUNT_ID`).

## Bootstrap order (one-time)

```bash
# 1. State bootstrap — creates the S3 state bucket + DynamoDB lock table
#    (uses local state for THIS stack only — it can't reference the bucket it's creating)
cd infra/terraform/state-bootstrap
terraform init && terraform apply

# 2. Initialise the main stack on the remote backend
#    scripts/init-backend.sh derives the bucket name from the active account
cd infra/terraform
bash scripts/init-backend.sh

# 3. Pre-apply guard — confirms you're targeting the right AWS account
export PPCRV_ACCOUNT_ID=023894313831   # fill in the real PPCRV account ID
bash scripts/check-account.sh
```

## Apply order (after bootstrap)

1. **Create the 4 ECR repos only** (so you can push images before the full apply):
   ```bash
   terraform apply -target=module.ecr
   ```
2. **Authenticate Docker to ECR** (replace `<account-id>` — get it from `aws sts get-caller-identity --profile ppcrv-prod`):
   ```bash
   aws ecr get-login-password --region ap-southeast-1 --profile ppcrv-prod \
     | docker login --username AWS --password-stdin <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com
   ```
3. **Build + push the API image**:
   ```bash
   git_sha=$(git rev-parse --short HEAD)
   docker build -f apps/api/Dockerfile -t <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv-prod-api:${git_sha} .
   docker push <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv-prod-api:${git_sha}
   ```
4. **Build + push the reset image** (same pattern, `ppcrv-prod-reset` repo).
5. **Copy `terraform.tfvars.example` → `terraform.tfvars`** and set `image_tag = "<git_sha>"`.
6. **Full apply** — creates VPC, Aurora, Redis, ALB, Fargate service, SSM secrets:
   ```bash
   bash scripts/check-account.sh   # re-verify right account
   terraform plan
   terraform apply
   ```
   The API task pulls the image from ECR at startup; `onModuleInit` creates the
   tables + seeds the default admin from the SSM-backed password (NOT the
   `ChangeMeNow!2026` literal).
7. **Read the admin password** (store in a password manager):
   ```bash
   aws ssm get-parameter --name /ppcrv/prod/default-admin-password \
     --with-decryption --query Parameter.Value --output text \
     --profile ppcrv-prod --region ap-southeast-1
   ```
8. **Smoke test**: `curl http://<ALB-DNS>/healthz` → 200.
9. **Login test**: `POST http://<ALB-DNS>/api/auth/login` with `admin` + the SSM
   password → `Set-Cookie: jwt=...` + 200.

> **Console SQL (no bastion needed):** the Aurora **Data API is enabled**, so you
> can query the private database from the **RDS → Query Editor** console using the
> Secrets Manager secret `ppcrv-prod-query-editor`, or via the CLI:
> `aws rds-data execute-statement --resource-arn <cluster-arn> --secret-arn <secret-arn> --database ppcrv --sql "SELECT * FROM users;"`.
> Useful for inspecting the `users` / `user_audit_log` / `parse_history` /
> `scan_records` tables during verification (Section D).

## How to update the app (rolling deploy)

```bash
git_sha=$(git rev-parse --short HEAD)
docker build -f apps/api/Dockerfile -t <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv-prod-api:${git_sha} .
docker push <account-id>.dkr.ecr.ap-southeast-1.amazonaws.com/ppcrv-prod-api:${git_sha}

# bump image_tag in terraform.tfvars to <git_sha>
bash scripts/check-account.sh
terraform apply
```

Terraform updates the task def → ECS performs a rolling deploy
(`maximum_percent=200`, `minimum_healthy_percent=100`). Zero-downtime if the
new `/healthz` passes; old tasks drain (120s deregistration delay) before new
tasks take traffic.

## How to update infra only

```bash
bash scripts/check-account.sh
terraform plan    # review the diff
terraform apply
```

## How to invoke the purge

See `infra/RESET-RUNBOOK.md`. The reset task has a dedicated IAM role scoped
ONLY to `rds:CreateDBClusterSnapshot` (it deliberately lacks the SSM read +
ECR pull permissions of the API role, so a compromised API cannot self-wipe).
`CONFIRM=ppcrv` must be supplied via `containerOverrides` at run time — it is
never baked into the task def.

## Setup for new developers

1. In the PPCRV AWS console, sign in with your IAM user → **IAM → Users →
   yourself → Security credentials → Create access key** (CLI use case). Store
   the secret in a password manager. (Each developer uses their **own** IAM
   user — no shared deploy user. CloudTrail attributes every action to your
   IAM user ARN.)
2. Add the key to `~/.aws/credentials` under `[ppcrv-prod]`.
3. Add `[profile ppcrv-prod]` with `region = ap-southeast-1` to `~/.aws/config`.
4. Verify you're targeting the right account:
   ```bash
   export PPCRV_ACCOUNT_ID=023894313831
   bash infra/terraform/scripts/check-account.sh
   ```
   Must print `OK: targeting PPCRV prod account 023894313831`.
5. `cd infra/terraform && bash scripts/init-backend.sh && terraform plan`.
6. Set a calendar reminder for **week 6 of the 3-month window** to rotate your
   access key (IAM → your user → Security credentials → Create another access
   key → update `~/.aws/credentials` → deactivate + delete the old key).
7. When the 3-month production window ends, deactivate + delete your access key
   in IAM.

## Phase A.2 deferred items (so the next engineer knows what's missing)

These are intentionally out of Phase A and gated on the verification checklist
(`docs/superpowers/plans/2026-08-10-aws-deployment-phase-a-verification.md`)
passing first:

- **UI hosting** — CloudFront two-origin pattern (S3 static UI + the existing
  ALB behind one `*.cloudfront.net` domain with built-in HTTPS); no GoDaddy /
  custom domain / ACM cert needed for the mainline A.2 slice.
- **Custom domain** — ACM cert (`us-east-1`) attached to the CloudFront
  distribution + GoDaddy CNAME → `*.cloudfront.net` (needs GoDaddy access).
- **ETL pipeline** — ETL Fargate task + Lambda S3-upload trigger + SNS + SQS
  (durable DLQ) + Athena + Redis rebuild script.
- **HA / hardening** — Redis multi-AZ replication group + CloudWatch alarms
  (CPU, 5xx, Redis evictions, Aurora connections) + Secrets Manager auto-
  rotation + TLS for Redis (`rediss://` +
  `transit_encryption_enabled = true`) + DB schema migration framework.
  (ALB S3 access logs were pulled forward into Phase A to support the
  Section C6 deploy 5xx check — bucket `ppcrv-alb-logs-<acct>-<region>`,
  prefix `ppcrv-prod`.)
- **CI/CD pipeline** — replacing laptop `terraform apply` with a pipeline.

## Cost sanity (Phase A MVP, idle)

~$73/mo: Aurora 0.5 ACU (~$15) + Redis `cache.t3.small` (~$15) + Fargate
2×0.5vCPU/1GB (~$10) + NAT GW (~$16) + ALB (~$16) + ECR+S3 state (~$1). Range
21% above the docs/v3 ~$790/yr target due to Aurora min 0.5 ACU + the NAT
gateway trade-off (accepted trade-off; revisit in HA / hardening slice).