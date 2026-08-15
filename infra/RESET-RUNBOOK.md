# RESET-RUNBOOK — Pre-Go-Live Data Purge

** Applies to:** Phase A production deployment (account `<PPCRV_ACCOUNT_ID>`, region `ap-southeast-1`).

## When to run

Run the reset task once, after dev-team testing of the AWS-hosted app is complete and **before** opening the app to real PPCRV users. The purge wipes all dev-team test data (users, audit log, parse history, scan records) and flushes Redis, then the API re-seeds a fresh default admin from SSM on its next boot.

**Never run this after real users have started using the app** — it deletes all user-uploaded scan records and the audit log. After the 3-month production window ends, deactivate the access key instead (see "End-of-window cleanup" in the plan's AWS Account & Credentials section).

## Pre-conditions (check before invoking)

- The API service is running and healthy (`curl http://<ALB-DNS>/healthz` returns 200; ECS service `ppcrv-prod-api` shows 2 running tasks).
- Aurora and Redis are reachable from the reset task (the reset task runs in the same private subnets + has the `reset_sg` security group, which has egress-all).
- You have `aws ecs:RunTask` IAM permission in your `ppcrv-prod` profile.
- You have confirmed the value of the `CONFIRM` env var: it is `ppcrv`. (The script refuses without it.)
- Confirm the AWS account you are about to act on:
  ```bash
  PPCRV_ACCOUNT_ID=023894313831 bash infra/terraform/scripts/check-account.sh
  ```
  Must print `OK: targeting PPCRV prod account 023894313831`. Do NOT run the reset against any other account.

## Steps

### 1. Belt-and-suspenders manual Aurora snapshot (optional, recommended)

The reset script creates an automatic pre-purge cluster snapshot, but take a manual one first as an extra restore point:

```bash
aws rds create-db-cluster-snapshot \
  --db-cluster-identifier ppcrv-prod \
  --db-cluster-snapshot-identifier ppcrv-manual-pre-reset-$(date +%s) \
  --profile ppcrv-prod \
  --region ap-southeast-1
```

Note the snapshot ID; it appears in **RDS → Snapshots** (Console) once `Status` reaches `available` (a few seconds for small DBs, longer if there's data).

### 2. Get the private subnet IDs + reset SG ID

The reset task runs in Fargate with `awsvpc` networking, so `aws ecs run-task` needs the private subnet IDs + `reset_sg` ID. Fetch them from Terraform state:

```bash
cd infra/terraform
PRIVATE_SUBNET_IDS=$(terraform output -json private_subnet_ids 2>/dev/null | jq -r '.[0]')
RESET_SG_ID=$(terraform output -json reset_sg_id 2>/dev/null | jq -r '.')
```

If those outputs aren't exposed at the root, read them from the VPC module:
```bash
PRIVATE_SUBNET_IDS=$(terraform show -json | jq -r '.values.root_module.child_modules[] | select(.address=="module.vpc") | .outputs.public_subnet_ids.value[0]')
RESET_SG_ID=$(terraform show -json | jq -r '.values.root_module.child_modules[] | select(.address=="module.vpc") | .outputs.reset_sg_id.value')
```

> The verify check in plan §2.17 (and verification doc Section D) uses the `reset_sg_id`. Confirm both values are present before continuing.

### 3. Invoke the reset task (with CONFIRM override)

```bash
aws ecs run-task \
  --cluster ppcrv-prod \
  --task-definition ppcrv-prod-reset \
  --launch-type FARGATE \
  --network-configuration "awsvpcConfiguration={subnets=[$PRIVATE_SUBNET_IDS],securityGroups=[$RESET_SG_ID],assignPublicIp=DISABLED}" \
  --overrides 'containerOverrides=[{name="reset",environment=[{name="CONFIRM",value="ppcrv"}]}]' \
  --profile ppcrv-prod \
  --region ap-southeast-1
```

Note the `tasks[0].taskArn` from the response — you'll use it to tail logs.

> The task def does **not** set `CONFIRM`. Without the `--overrides` flag above, the script logs "CONFIRM mismatch, exiting" and exits non-zero (no data touched). This is the safety gate.

### 4. Tail CloudWatch Logs to confirm the purge ran

```bash
aws logs tail /ecs/ppcrv-prod-reset --follow --profile ppcrv-prod --region ap-southeast-1
```

You should see — in order:
1. `Snapshot created: arn:aws:rds:...:cluster-snapshot:ppcrv-reset-<timestamp>`
2. `TRUNCATE OK`
3. `FLUSHDB OK`
4. `S3 purge: no-op in Phase A ...`
5. `Re-seed reminder: restart the API service to re-run onModuleInit and seed the default admin from SSM.`

If you instead see `CONFIRM mismatch, exiting` and the task exits non-zero, the override did not apply — retry step 3.

### 5. Restart the API service to re-trigger onModuleInit (re-seeds default admin)

```bash
aws ecs update-service \
  --cluster ppcrv-prod \
  --service ppcrv-prod-api \
  --force-new-deployment \
  --profile ppcrv-prod \
  --region ap-southeast-1
```

Wait for the rolling deploy to complete — the new tasks run `onModuleInit`, see the empty `users` table, and seed the default admin from the SSM-backed `DEFAULT_ADMIN_USERNAME` + `DEFAULT_ADMIN_PASSWORD`. Verify with `aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-api` until `runningCount == desiredCount == 2`.

### 6. Read the fresh admin password from SSM

```bash
aws ssm get-parameter \
  --name /ppcrv/prod/default-admin-password \
  --with-decryption \
  --query Parameter.Value \
  --output text \
  --profile ppcrv-prod \
  --region ap-southeast-1
```

Store it in a password manager immediately. (The `ChangeMeNow!2026` literal from `.env.example` was NOT used — the password was generated by the `secrets` Terraform module as a random value and stored in SSM. See plan §2.5.)

### 7. Login as admin to confirm a fresh DB

- Open `http://<ALB-DNS>/healthz` → 200.
- `POST http://<ALB-DNS>/api/auth/login` with `admin` + the SSM password → 200, `Set-Cookie: jwt=...` with `role: ADMIN`.
- Login with a deliberately wrong password → 401 (confirms auth actually checks the password).
- Browse to `/user-management` (or `GET /api/users` with the cookie) → exactly one user (the seeded admin), no dev-team accounts.

## Audit trail (CloudTrail)

The purge is CloudTrail-logged under the `RunTask` event — your IAM user ARN + timestamp are recorded:

```bash
aws cloudtrail lookup-events \
  --lookup-attributes AttributeName=EventName,AttributeValue=RunTask \
  --profile ppcrv-prod \
  --region ap-southeast-1
```

Find your invocation; the `userIdentity.arn` field shows the specific engineer who ran the purge. This is why we use a per-developer IAM user (not a shared deploy key).

## If something goes wrong (restore from snapshot)

1. Identify the snapshot (the script's automatic `ppcrv-reset-<timestamp>` **or** your manual `ppcrv-manual-pre-reset-*`).
2. In the Console (or via CLI): **RDS → Databases → ppcrv-prod → Actions → Restore to point in time** (or restore from cluster snapshot), creating a new cluster from the snapshot.
3. Point the API at the restored cluster (update `aurora_endpoint` in the Terraform → `terraform apply`), confirm `GET /healthz` returns 200, then delete the wiped cluster.

## Verification checklist (see `2026-08-10-aws-deployment-phase-a-verification.md` Section D)

- [ ] Reset task WITHOUT `CONFIRM` → "CONFIRM mismatch, exiting" + exit non-zero (safety gate works)
- [ ] Reset task WITH `CONFIRM=ppcrv` → snapshot ARN + `TRUNCATE OK` + `FLUSHDB OK` + re-seed hint in CloudWatch
- [ ] Aurora `ppcrv-reset-<timestamp>` cluster snapshot exists in **RDS → Snapshots**
- [ ] After restarting the API, login with the SSM admin password succeeds (fresh DB re-seeded)
- [ ] CloudTrail shows the `RunTask` event with your IAM user name + timestamp