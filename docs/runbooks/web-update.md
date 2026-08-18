# Web UI Update Runbook — Phase A.2 Slice 1 (Path B: Fargate container)

> How to ship a change to the Next.js web UI. The web app runs as a **Fargate container** (same model as the API), fronted by CloudFront + the shared ALB. There is **no S3 static export** — a UI change is a new container image, not an `s3 sync`.

**Audience:** operator with `ppcrv-prod` AWS profile + repo access.
**Region:** `ap-southeast-1`. **Branch:** `feature/aws-planning`.
**Image registry:** `ppcrv/web` ECR repo (URI from `terraform output -raw ecr_web_uri`).
**Public URL:** `https://<cloudfront_domain>/` (from `terraform output -raw cloudfront_domain`). HTTPS via CloudFront's default `*.cloudfront.net` cert (custom domain arrives in Slice 2).

---

## TL;DR

1. `cd` to repo root, branch `feature/aws-planning`, working tree clean, deps installed.
2. Build the web image for **ARM64** (Fargate runs Graviton — same as the API task).
3. Push it to `ppcrv/web` tagged with the git SHA.
4. Bump `web_image_tag` in `infra/terraform/terraform.tfvars` to that SHA.
5. `terraform plan` → review → `terraform apply`.
6. Smoke test `https://<cloudfront_domain>/login` → 200, and a hard-refresh.

~5 min end to end once the image is pushed.

---

## Prerequisites (one-time)

- AWS CLI v2 with the `ppcrv-prod` profile pointing at account `023894313831`. Verify:
  ```bash
  aws sts get-caller-identity --profile ppcrv-prod --query Account --output text   # -> 023894313831
  ```
  (Never read `~/.aws/credentials` / `~/.aws/config` yourself; this command is the only auth check.)
- Docker running locally (Apple Silicon is fine — we build ARM64).
- Terraform >= 1.7, initialized on the remote backend:
  ```bash
  cd infra/terraform && terraform init
  ```
- Resolve live values once:
  ```bash
  CF_DOMAIN=$(terraform -chdir=infra/terraform output -raw cloudfront_domain)
  WEB_ECR=$(terraform -chdir=infra/terraform output -raw ecr_web_uri)
  echo "CF=$CF_DOMAIN  ECR=$WEB_ECR"
  ```

---

## Step 1 — Make + commit the UI change

Develop and **commit** the UI change to `feature/aws-planning` first (so `git revert` / the prior SHA is always reachable). Note the commit SHA you will deploy.

```bash
git commit -m "<your ui change>"
SHA=$(git rev-parse --short HEAD)
echo "will deploy web image $SHA"
```

> `NEXT_PUBLIC_*` env vars are inlined at **build** time — if you change any `process.env.NEXT_PUBLIC_*` usage, rebuild. The web app uses same-origin `/api` (no `NEXT_PUBLIC_API_URL` needed in prod: CloudFront + the ALB path-route `/api/*` → API keep UI and API on one domain).

## Step 2 — Build the ARM64 image

From the repo root (the Dockerfile expects the monorepo context):

```bash
docker build --platform linux/arm64 -f apps/web/Dockerfile \
  -t "$WEB_ECR:$SHA" .
```

Smoke it locally if you want (optional):
```bash
docker run --rm -d -p 3000:3000 --name ppcrv-web-verify "$WEB_ECR:$SHA"
sleep 2; curl -s -o /dev/null -w '%{http_code}\n' http://localhost:3000/login   # expect 200
docker rm -f ppcrv-web-verify
```

## Step 3 — Push to ECR

```bash
aws ecr get-login-password --region ap-southeast-1 --profile ppcrv-prod \
  | docker login --username AWS --password-stdin "$(aws sts get-caller-identity --profile ppcrv-prod --query Account --output text).dkr.ecr.ap-southeast-1.amazonaws.com"

docker push "$WEB_ECR:$SHA"
```

ECR `scan-on-push` is on; check for HIGH/CRITICAL findings and address if any (Phase A accepted the un-hardened `node` base risk; Slice 4 hardening will revisit):
```bash
aws ecr describe-image-scan-findings --repository-name ppcrv/web --image-id imageTag="$SHA" \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'imageScanFindings.findings | [?attributes[?key==\'severity\' && value==\'HIGH\']] | length(@)'
```

## Step 4 — Bump `web_image_tag` and apply

```bash
cd infra/terraform
# edit terraform.tfvars: set web_image_tag = "<SHA>"  (the file is gitignored)
terraform plan
```

**Read the plan.** You should see roughly:
- `~` `aws_ecs_task_definition.web` (new image → new revision)
- `~` `aws_ecs_service.web` in-place (triggers a rolling redeploy)
- (No changes to the API service, ALB, CloudFront, or the ALB SG.)

**`terraform apply` is gated** — only run it after reviewing the plan and confirming you are targeting account `023894313831`:
```bash
PPCRV_ACCOUNT_ID=023894313831 bash scripts/check-account.sh   # prints OK before you apply
terraform apply
```

The web service rolls: `deployment_minimum_healthy_percent=0, maximum_percent=200` lets the single web task be replaced (a brief gap is acceptable for MVP; bump `web_desired_count` to 2 + change min_healthy to 100 in tfvars if you need zero-downtime web deploys).

## Step 5 — Verify

```bash
curl -s -o /dev/null -w '%{http_code}\n' "https://$CF_DOMAIN/login"        # expect 200
curl -s -o /dev/null -w '%{http_code}\n' "https://$CF_DOMAIN/healthz"      # expect 200 (route -> api TG)
# API login still works end-to-end:
curl -i -X POST "https://$CF_DOMAIN/api/auth/login" -H 'Content-Type: application/json' \
  -d "{\"username\":\"$ADMIN_USER\",\"password\":\"$ADMIN_PASS\"}"          # expect 201 + Set-Cookie ppcv_token=...
```
Hard-refresh the UI in a private window to confirm the new build.

Watch the rolling deploy finish:
```bash
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-web \
  --profile ppcrv-prod --region ap-southeast-1 \
  --query 'services[0].{running:runningCount,desired:desiredCount,deployments:deployments[].{status:status,running:runningCount}}'
# -> running==desired==1, one PRIMARY deployment
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-web \
  --profile ppcrv-prod --region ap-southeast-1 --query 'services[0].events[0:5].message'
```

---

## Rollback

**Fast path (no Terraform):** point the web service back at the prior task-def revision (the old image stays in ECR; lifecycle keeps the last 10):
```bash
OLD_ARN=<previous ppcrv-prod-web task def ARN>
aws ecs update-service --cluster ppcrv-prod --service ppcrv-prod-web \
  --task-definition "$OLD_ARN" --profile ppcrv-prod --region ap-southeast-1
# then set web_image_tag back to the old SHA in terraform.tfvars so state matches.
```

**Full path:** `git revert` the UI commit → rebuild + repush at the reverted SHA (or reuse the previously-pushed tag if still in ECR) → bump `web_image_tag` → `terraform apply`.

---

## Interaction with API updates

Independent. CloudFront + the ALB route `/api/*` straight to the API target group, so an API change (build → push `ppcrv/api:<sha>` → bump `image_tag` → `terraform apply`, per the Phase A runbook in `infra/terraform/README.md`) needs no web redeploy, and a web change needs no API redeploy. When both change, run the two procedures independently in any order.

---

## What does NOT change in a web-only update

- CloudFront distribution, the ALB, the ALB listener rules (`/api/*` + `/healthz` → api, `/*` → web), the ALB SG (0.0.0.0/0; access is gated by the secret-header listener rules + default 403, not by the SG), the `ppcrv/web` ECR repo. A UI-only update touches only the web task definition + the web ECS service.

## Notes / gotchas

- The web container listens on **port 3000**. The web target group health check is `/login` (the unauthenticated middleware passes `/login` through → 200). Don't change the port without updating both the Dockerfile and the Terraform TG.
- `next.config.ts` keeps `output: 'standalone'` and the local-dev `rewrites()` proxy; in production the ALB routes `/api/*` to the API before the web container ever sees it, so the rewrite is harmless — do not remove it.
- The API's auth cookies are `Secure` (NODE_ENV=production); they only work over HTTPS. Users MUST hit `https://$CF_DOMAIN/...` (the ALB-curl path used in Phase A verification no longer works — direct `http://<ALB-DNS>` is rejected with 403 by the ALB listener, which requires the `x-origin-verify` header that only CloudFront adds).
- Slice 2 will swap the CloudFront `viewer_certificate` from the default cert to an ACM cert for a custom domain (us-east-1 provider alias is already in place). This runbook's steps don't change for Slice 2 — only the public URL does.