#!/usr/bin/env bash
# Pre-apply guard: verifies the active AWS account matches the expected PPCRV account.
# The expected account ID is NOT hardcoded — set it via the PPCRVO_ACCOUNT_ID env var
# so this script is reusable across AWS accounts without editing the repo.
#
# Usage:  PPCRVO_ACCOUNT_ID=023894313831 bash infra/terraform/scripts/check-account.sh
# Exit 0 = OK; Exit 1 = account mismatch or env var missing.

set -euo pipefail

EXPECTED_ACCOUNT="${PPCRV_ACCOUNT_ID:?PPCRV_ACCOUNT_ID env var must be set (e.g. export PPCRV_ACCOUNT_ID=023894313831)}"

ACTUAL_ACCOUNT=$(aws sts get-caller-identity --profile ppcrv-prod --query Account --output text)

if [ "${ACTUAL_ACCOUNT}" != "${EXPECTED_ACCOUNT}" ]; then
  echo "ERROR: active account (${ACTUAL_ACCOUNT}) does not match expected (${EXPECTED_ACCOUNT}). Aborting." >&2
  exit 1
fi

echo "OK: targeting PPCRV prod account ${ACTUAL_ACCOUNT}"