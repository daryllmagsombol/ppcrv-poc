#!/usr/bin/env bash
# Phase A post-apply smoke test — exercises the live ALB end-to-end.
#
# Pulls the ALB DNS from `terraform output` and the admin credentials from SSM,
# then runs the 5 Phase A verification checks (plan section 2.16 steps 11-12 +
# verification doc Section C items 1-5):
#   1. GET  /healthz                          -> 200 {"status":"ok"}
#   2. GET  /api/users (no cookie)            -> 401  (JWT guard active)
#   3. POST /api/auth/login (SSM password)   -> 200 + Set-Cookie: jwt=...
#   4. POST /api/auth/login (ChangeMeNow!)   -> 401  (proves SSM seeding, not .env.example)
#   5. GET  /api/users (with cookie)          -> 200  (admin can list users)
#
# Usage:  bash infra/terraform/scripts/smoke-test.sh
# Optional env vars:
#   AWS_PROFILE (default ppcrv-prod), AWS_REGION (default ap-southeast-1),
#   SMOKE_TIMEOUT (seconds to wait for /healthz; default 300)
#
# Run from infra/terraform/. Requires the ppcrv-prod profile in ~/.aws/config.

set -uo pipefail

AWS_PROFILE="${AWS_PROFILE:-ppcrv-prod}"
AWS_REGION="${AWS_REGION:-ap-southeast-1}"
SMOKE_TIMEOUT="${SMOKE_TIMEOUT:-300}"
COOKIE_FILE="$(mktemp -t ppcrv-smoke-cookie.XXXXXX)"
trap 'rm -f "${COOKIE_FILE}"' EXIT

PASS=0
FAIL=0

pass() { echo "  [PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "  [FAIL] $1" >&2; echo "    expected: $2" >&2; echo "    got:      ${3:0:200}" >&2; FAIL=$((FAIL + 1)); }

check_http_code() {
  local name="$1" expected="$2" actual="$3"
  if printf '%s' "${actual}" | grep -qE "^${expected}\$"; then
    pass "${name}"
  else
    fail "${name}" "HTTP ${expected}" "HTTP ${actual}"
  fi
}

echo "=== Phase A smoke test ==="
echo "profile: ${AWS_PROFILE} | region: ${AWS_REGION}"
echo

# Resolve the live ALB DNS from Terraform output (run from this dir).
ALB_DNS="$(terraform output -raw alb_dns 2>/dev/null || true)"
if [ -z "${ALB_DNS}" ]; then
  echo "[FATAL] terraform output 'alb_dns' is empty — run from infra/terraform/ after 'terraform apply'." >&2
  exit 2
fi
echo "ALB DNS: http://${ALB_DNS}"

# Resolve the seeded admin username + password from SSM.
ADMIN_USER="$(aws ssm get-parameter --name /ppcrv/prod/default-admin-user \
  --with-decryption --query Parameter.Value --output text \
  --profile "${AWS_PROFILE}" --region "${AWS_REGION}")"
ADMIN_PASS="$(aws ssm get-parameter --name /ppcrv/prod/default-admin-password \
  --with-decryption --query Parameter.Value --output text \
  --profile "${AWS_PROFILE}" --region "${AWS_REGION}")"
echo "admin user (from SSM): ${ADMIN_USER}  (password redacted)"
echo

# The ECS service may still be booting (Aurora takes ~10 min to provision during
# apply; the API tasks crash-loop until Aurora is reachable). Poll /healthz until
# it returns 200 or SMOKE_TIMEOUT seconds elapse.
echo "Waiting up to ${SMOKE_TIMEOUT}s for GET /healthz to return 200..."
DEADLINE=$(( $(date +%s) + SMOKE_TIMEOUT ))
HEALTH_HTTP=""
while [ "$(date +%s)" -lt "${DEADLINE}" ]; do
  HEALTH_HTTP="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://${ALB_DNS}/healthz" 2>/dev/null || echo "000")"
  if [ "${HEALTH_HTTP}" = "200" ]; then
    break
  fi
  printf '.'
  sleep 10
done
echo
echo

# 1. /healthz
check_http_code "GET /healthz returns 200" '200' "${HEALTH_HTTP}"

# 2. Unauthenticated /api/users (JWT guard rejects)
 USERS_NO_COOKIE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://${ALB_DNS}/api/users" 2>/dev/null || echo "000")"
check_http_code "GET /api/users without cookie returns 401 (JWT guard active)" '401' "${USERS_NO_COOKIE}"

# 3. Login with the SSM admin password — expect 2xx + Set-Cookie: pprcv_token=...
# Capture Set-Cookie headers manually because the cookie carries Secure flag and
# curl's cookie jar refuses to store Secure cookies over plain HTTP (the Phase A
# ALB is HTTP-only; CloudFront HTTPS arrives in A.2 slice 1). The JWT guard only
# validates the pprcv_token cookie (jwt-auth.guard.ts:33) — pprcv_session is
# middleware-only, so the smoke test sends just the real pprcv_token value.
LOGIN_RESP="$(curl -s -i --max-time 15 -X POST "http://${ALB_DNS}/api/auth/login" \
  -H "Content-Type: application/json" \
  -d "{\"username\":\"${ADMIN_USER}\",\"password\":\"${ADMIN_PASS}\"}" 2>/dev/null || true)"
LOGIN_HTTP="$(printf '%s' "${LOGIN_RESP}" | awk 'NR==1 {gsub(/HTTP\/[0-9.]+ /,""); print}')"
LOGIN_HAS_TOKEN_COOKIE="$(printf '%s' "${LOGIN_RESP}" | perl -ne 'print "1\n" if /Set-Cookie: pprcv_token=/' | wc -l | tr -d ' ')"
# Extract the pprcv_token JWT value from the Set-Cookie header (manual cookie jar
# — bypass curl's jar so the Secure-flag cookie can still be sent over HTTP).
# Uses perl: the cookie carries Secure so curl's jar won't store it over plain
# HTTP, and perl handles multiline strings cleanly without grep's binary-skip
# quirk on CRLF. NOTE: the cookie name is `pprcv_token` (r-before-c, matching
# apps/api/src/modules/auth/auth.types.ts:50 — the actual source constant), not
# the project-name order `ppcrv_token`.
PPCRV_TOKEN="$(printf '%s' "${LOGIN_RESP}" | perl -nle 'print $1 if /pprcv_token=([A-Za-z0-9_.-]+)/' | head -1)"
if printf '%s' "${LOGIN_HTTP}" | grep -qE '^(200|201) ' && [ "${LOGIN_HAS_TOKEN_COOKIE}" -gt 0 ]; then
  pass "POST /api/auth/login with SSM password returns 2xx + Set-Cookie: pprcv_token=..."
else
  fail "POST /api/auth/login with SSM password returns 2xx + Set-Cookie: pprcv_token=..." \
    "HTTP 200|201 + Set-Cookie: pprcv_token=" \
    "HTTP ${LOGIN_HTTP}; Set-Cookie pprcv_token present=${LOGIN_HAS_TOKEN_COOKIE}"
fi

# 4. Login with the ChangeMeNow!2026 literal — must fail (proves SSM seeding)
WRONG_HTTP="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 -X POST "http://${ALB_DNS}/api/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"ChangeMeNow!2026"}' 2>/dev/null || echo "000")"
check_http_code "POST /api/auth/login with ChangeMeNow!2026 returns 401 (proves SSM seeding, not .env.example)" '401' "${WRONG_HTTP}"

# 5. Authenticated /api/users with the pprcv_token cookie from step 3 — expect 200
# Bypasses curl's cookie jar (curl won't store Secure-over-HTTP cookies); send the
# Cookie header manually so the JWT reaches the guard. Only pprcv_token is needed
# (jwt-auth.guard.ts:33 reads only that cookie; pprcv_session is optional infra).
if [ -n "${PPCRV_TOKEN}" ]; then
  USERS_WITH_COOKIE="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 \
    -H "Cookie: pprcv_token=${PPCRV_TOKEN}" \
    "http://${ALB_DNS}/api/users" 2>/dev/null || echo "000")"
  check_http_code "GET /api/users with pprcv_token cookie returns 200 (admin can list users)" '200' "${USERS_WITH_COOKIE}"
else
  echo "  [SKIP] GET /api/users with cookie — no pprcv_token extracted from step 3 (login failed to set cookie)" >&2
fi

echo
echo "=== Smoke test complete: ${PASS} passed, ${FAIL} failed ==="

if [ "${FAIL}" -gt 0 ]; then
  exit 1
fi
exit 0