#!/usr/bin/env bash
# Derives the Terraform remote-state backend config from the active AWS account
# and runs `terraform init`. Keeps the stack reusable across AWS accounts with
# zero committed hardcoding — the state bucket is named after the active account.
#
# Usage:  bash infra/terraform/scripts/init-backend.sh
# Prereq: the state-bootstrap stack must already have been applied in the active
#        account (creates ppcrv-tfstate-<account-id>-<region> + ppcrv-tfstate-lock).

set -euo pipefail

AWS_PROFILE="${AWS_PROFILE:-ppcrv-prod}"
AWS_REGION="${AWS_REGION:-ap-southeast-1}"

ACCOUNT_ID=$(aws sts get-caller-identity --profile "${AWS_PROFILE}" --query Account --output text)
STATE_BUCKET="ppcrv-tfstate-${ACCOUNT_ID}-${AWS_REGION}"
LOCK_TABLE="ppcrv-tfstate-lock"

echo "Initializing Terraform against state bucket: ${STATE_BUCKET} (account ${ACCOUNT_ID}, profile ${AWS_PROFILE})"

terraform init -reconfigure \
  -backend-config="bucket=${STATE_BUCKET}" \
  -backend-config="region=${AWS_REGION}" \
  -backend-config="profile=${AWS_PROFILE}" \
  -backend-config="dynamodb_table=${LOCK_TABLE}"