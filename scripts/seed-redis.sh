#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

format_duration() {
  local s=$1
  printf '%dm %ds' $((s / 60)) $((s % 60))
}

if [ -z "${REDIS_URL:-}" ]; then
  export REDIS_URL=$(grep '^REDIS_URL=' "$ROOT/apps/api/.env" 2>/dev/null | cut -d'=' -f2-)
  if [ -z "${REDIS_URL:-}" ]; then
    echo "ERROR: REDIS_URL not set (env or apps/api/.env)"
    exit 1
  fi
  echo "  ℹ  Read REDIS_URL from apps/api/.env"
fi

echo ""
echo "╔══════════════════════════════════════════════════════════════╗"
echo "║  Redis Seed"
echo "║  Started: $(date '+%Y-%m-%d %H:%M:%S')"
echo "╚══════════════════════════════════════════════════════════════╝"

TMPFILE=$(mktemp)
trap 'rm -f "$TMPFILE"' EXIT

STEP_START=$(date +%s)

npx ts-node "$ROOT/apps/api/scripts/seed-redis.ts" > "$TMPFILE" 2>&1 &
PID=$!

SPINNER='-\|/'
i=0
while kill -0 "$PID" 2>/dev/null; do
  elapsed=$(($(date +%s) - STEP_START))
  printf "\r  %s  Running...  %s" "${SPINNER:$((i % 4)):1}" "$(format_duration $elapsed)" >&2
  sleep 0.5
  ((i++))
done

EXIT_CODE=0
wait "$PID" || EXIT_CODE=$?

STEP_END=$(date +%s)
DURATION=$((STEP_END - STEP_START))

if [ $EXIT_CODE -eq 0 ]; then
  printf "\r  ✓  Done  %s\n" "$(format_duration $DURATION)" >&2
else
  printf "\r  ✗  Failed  %s\n" "$(format_duration $DURATION)" >&2
fi

echo ""
cat "$TMPFILE"

trap - EXIT
rm -f "$TMPFILE"

if [ $EXIT_CODE -ne 0 ]; then
  exit $EXIT_CODE
fi

echo ""
echo "══════════════════════════════════════════════════════════════════"
echo "  ✓  Seed complete"
echo "  Time:     $(format_duration $DURATION)"
echo "  Finished: $(date '+%Y-%m-%d %H:%M:%S')"
echo "══════════════════════════════════════════════════════════════════"
