# Session Log — 2026-08-18 (Phase B.0 CD automation: SSM image tags + deploy role + auto-deploy on master)

**Scope:** Replace the remaining manual deploy step ("bump image tag in `terraform.tfvars` + `terraform apply`") with full continuous deployment — merge to `master` auto-deploys web/api/etl. Image tags move from a gitignored `terraform.tfvars` to SSM Parameter Store; a dedicated OIDC deploy role runs `terraform apply` in CI.
**Branch:** `feature/aws-planning` · **AWS profile:** `ppcrv-prod` · **Account:** `023894313831` · **Region:** `ap-southeast-1`
**Commits:** `d6930ff` (web CI/CD + x86_64) · `39e623d` (SSM tags + deploy role + deploy jobs) · `cc5c13f` (PR #44 merge, first auto-deploy)
**Deploy role:** `arn:aws:iam::023894313831:role/ppcrv-prod-github-actions-deploy`

---

## Objective

- Bring the web app to the same automated CI/CD standard as API/ETL (was manual per `docs/runbooks/web-update.md`).
- Automate the last manual step for **all three** apps: after a PR merges to `master`, the changed app is built, pushed, and rolled to prod without a laptop.
- Keep Terraform as the single source of truth (no drift, no `aws ecs update-service` side effects).

---

## What changed

### 1. Web CI/CD parity (commit `d6930ff`)
- Added `.github/workflows/build-and-push-web.yml` (OIDC, `linux/amd64`, corrected arch sanity check that filters buildx attestation manifests).
- Web ECS task def `runtime_platform` `ARM64 → X86_64` (matches API/ETL; GA `ubuntu-latest` builds x86 natively).
- Added `ppcrv/prod-web` to the OIDC push role's `ecr_repo_arns`.

### 2. Image tags → SSM Parameter Store (commit `39e623d`)
| SSM param | App(s) |
|---|---|
| `/ppcrv/prod/image-tag` | api (+ reset task) |
| `/ppcrv/prod/web-image-tag` | web |
| `/ppcrv/prod/etl-image-tag` | etl (+ load-ref task) |

- New `infra/terraform/ssm-tags.tf` — three `data "aws_ssm_parameter"` (read-only, so CI `put-parameter` never shows as drift).
- Repointed module inputs (`fargate-api`/`fargate-web`/`fargate-etl`/`load-ref-task`) to the SSM data sources; removed the root `image_tag`/`web_image_tag`/`etl_image_tag` variables and their `terraform.tfvars`/`.example` entries.

### 3. Deploy IAM role
- `ppcrv-prod-github-actions-deploy`, `AdministratorAccess`, OIDC trust scoped to `sub = repo:novare-technologies/sqe-ppcrv-revamp:environment:prod` (both `aud` values).
- Rationale (accepted): a scoped least-priv policy for a stack spanning ECS/ALB/VPC/RDS/ElastiCache/EFS/S3/IAM/KMS/Lambda/Glue/SNS/SQS/CloudFront is too brittle. Mitigation = Environment gating + master branch protection, **not** IAM scoping.
- New outputs: `github_actions_deploy_role_arn` (root) / `deploy_role_arn` (module).

### 4. Deploy job (per workflow)
Each `build-and-push-{web,api,etl}.yml` gained a `deploy` job:
- `needs` the build job, `if: github.ref == 'refs/heads/master'`, `environment: prod`.
- OIDC (deploy role) → account check → `aws ssm put-parameter` the new tag → `terraform init` (S3 backend derived from `AWS_ACCOUNT_ID`) → `terraform apply -auto-approve -var="aws_profile="`.
- `-var="aws_profile="` forces the provider off the `ppcrv-prod` shared-config profile onto the OIDC env credentials (covers both the default and `us-east-1` alias providers).
- Build jobs expose `outputs.tag` for the deploy job.

### 5. Trigger scope
`push.branches` changed from `[feature/aws-planning, master]` → `[master]` in all three workflows. `workflow_dispatch` retained for manual branch builds.

---

## Incident — 503 on `/results` after first auto-deploy

**Symptom:** `https://dw0jiye9e8sr0.cloudfront.net/results` returned 503 shortly after the PR #44 merge.

**Root cause (NOT a code error):** the deploy roll window. The web service is a **single Fargate task** with `deployment_minimum_healthy_percent = 0`, so ECS stops the old task before the new one passes its `/login` health check. During that window there are 0 healthy targets → ALB returns 503 → CloudFront 503. The new task also failed its container `/login` health check a couple of times (startPeriod 60s + 3 retries) before stabilizing, stretching the gap. App logs showed `Ready in 476ms` with no errors; the code change (a `<h1>` text marker) was unrelated to `/login`.

**Resolution:** self-healed once a task passed health checks. Verified `running 1/1`, single `PRIMARY` (rev `:3`), and `login`/`results`/`/`/`healthz` all `200`. The `"test deploy"` marker rendered live, confirming the pipeline worked end-to-end.

---

## Future improvements (deferred)

1. **Zero-downtime web deploys** (will recur on every web deploy otherwise): set `web_desired_count = 2` and `deployment_minimum_healthy_percent = 100` in `modules/fargate-web/main.tf`. Already documented as the MVP tradeoff in `web-update.md`; not applied yet.
2. **Deploy approval gate** — the `prod` Environment's "Required reviewers" is unavailable on the standard/private GitHub plan, so we restricted the environment to the `master` branch instead (auto-deploy on merge, relying on PR review). Revisit if the plan upgrades.
3. **Doc updates** — `web-update.md`, `etl-upload.md`, and `infra/terraform/README.md` still describe the laptop "bump tag + apply" flow; update to the SSM + auto-deploy flow. Stale "Update `terraform.tfvars`" notices in the workflows were already corrected.
4. **Optional hardening** — `provenance: false` on `build-push-action` if buildx attestation manifests are ever unwanted in the image index.

---

## Key learnings

- **`aws_ssm_parameter.value` is Sensitive** in the AWS provider; feeding it into `container_definitions` propagates sensitivity and produced phantom diffs across every ECS task def **and** its IAM roles (a full `terraform plan` went from a clean `3 change` to `19 change`). Fix: read `insecure_value` for plain `String` params (tags are not secrets). Verified via `terraform providers schema`.
- **Confirm "clean plan" claims empirically** — the drift was proven pre-existing/self-inflicted by `git stash`-ing the changes and re-planning (clean baseline), then bisecting the offending change.
- **GitHub Environments on a private/standard plan** lack required-reviewers; branch-restriction is the fallback gate.
- The deploy role's OIDC trust uses `sub = repo:…:environment:<name>` (not `ref:…`), which pairs with the `environment:` job key — verified live via `aws iam get-role`.

---

## Relevant files

- `.github/workflows/build-and-push-{web,api,etl}.yml` — `outputs.tag` + `deploy` job (master-only, `environment: prod`)
- `infra/terraform/ssm-tags.tf` — SSM data sources (`insecure_value`)
- `infra/terraform/main.tf` — module inputs repointed to SSM
- `infra/terraform/variables.tf`, `terraform.tfvars`, `terraform.tfvars.example` — removed tag variables
- `infra/terraform/modules/github-oidc-ecr-push/{main,variables,outputs}.tf` — deploy role + trust + outputs
- `infra/terraform/outputs.tf` — `github_actions_deploy_role_arn`
- `apps/web/src/app/results/page.tsx` — the test-change marker used to verify the pipeline
