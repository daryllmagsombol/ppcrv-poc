#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

OVERALL_START=$(date +%s)

TMPFILE=""

format_duration() {
  local s=$1
  printf '%dm %ds' $((s / 60)) $((s % 60))
}

run_with_progress() {
  local label="$1"
  shift

  TMPFILE=$(mktemp)
  trap 'rm -f "$TMPFILE"' EXIT

  echo ""
  echo "╔══════════════════════════════════════════════════════════════╗"
  echo "║  $label"
  echo "║  Started: $(date '+%Y-%m-%d %H:%M:%S')"
  echo "╚══════════════════════════════════════════════════════════════╝"

  local step_start
  step_start=$(date +%s)

  "$@" > "$TMPFILE" 2>&1 &
  local pid=$!

  local spinner='-\|/'
  local i=0
  while kill -0 "$pid" 2>/dev/null; do
    local elapsed
    elapsed=$(($(date +%s) - step_start))
    printf "\r  %s  Running...  %s" "${spinner:$((i % 4)):1}" "$(format_duration $elapsed)" >&2
    sleep 0.5
    ((i++))
  done

  local exit_code=0
  wait "$pid" || exit_code=$?

  local step_end
  step_end=$(date +%s)
  local duration=$((step_end - step_start))

  if [ $exit_code -eq 0 ]; then
    printf "\r  ✓  Done  %s\n" "$(format_duration $duration)" >&2
  else
    printf "\r  ✗  Failed  %s\n" "$(format_duration $duration)" >&2
  fi

  cat "$TMPFILE"
  trap - EXIT
  rm -f "$TMPFILE"

  if [ $exit_code -ne 0 ]; then
    return $exit_code
  fi
}

# ── Aggregation ──────────────────────────────────────────────────

run_with_progress "ETL Aggregation" \
  python3 "$ROOT/apps/etl/scripts/run_aggregation.py" "$@"

# ── Redis Seed ───────────────────────────────────────────────────

if [ -z "${REDIS_URL:-}" ]; then
  export REDIS_URL=$(grep '^REDIS_URL=' "$ROOT/apps/api/.env" 2>/dev/null | cut -d'=' -f2-)
  if [ -z "${REDIS_URL:-}" ]; then
    echo ""
    echo "  ⚠  REDIS_URL not set (env or apps/api/.env) — skipping Redis seed"
    run_without_seed=true
  else
    echo ""
    echo "  ℹ  Read REDIS_URL from apps/api/.env"
    run_without_seed=false
  fi
else
  run_without_seed=false
fi

if [ "${run_without_seed:-false}" = false ]; then
  export CSV_PATH="${1:-}"
  run_with_progress "Redis Seed" \
    npx ts-node "$ROOT/apps/api/scripts/seed-redis.ts"
fi

# ── Summary ──────────────────────────────────────────────────────

OVERALL_END=$(date +%s)
TOTAL=$((OVERALL_END - OVERALL_START))

echo ""
echo "══════════════════════════════════════════════════════════════════"
echo "  ✓  Pipeline complete"
echo "  Total time: $(format_duration $TOTAL)"
echo "  Finished:   $(date '+%Y-%m-%d %H:%M:%S')"
echo "══════════════════════════════════════════════════════════════════"
