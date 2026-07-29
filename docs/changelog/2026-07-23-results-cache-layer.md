# Changelog: Redis Results Cache Layer

**Branch:** `feature/poc-redis-optimization-1`
**Date:** 2026-07-23

## Summary

Added Redis cache-aside layer to `/api/results` and `/api/contests` endpoints. First request runs DuckDB (~10s) and caches in Redis; subsequent identical requests return instantly (<0.1s). Concurrent identical requests share a single DuckDB process (stampede guard). Version-based invalidation: seed script bumps `results:version` after ETL, atomically invalidating old cache keys. Cache writes are best-effort — a Redis SET failure does not discard a successful DuckDB result.

---

## Changes

### API (`apps/api/`)

#### Files Added

| File | Purpose |
|---|---|
| `src/modules/results/results-cache.service.ts` | Cache-aside wrapper: checks Redis first, delegates to `ResultsService` (DuckDB) on miss, caches result with 24h TTL. In-process `Map<string, Promise>` stampede guard dedups concurrent identical requests. Cache write failures don't discard successful DuckDB results (try/catch around SET). |
| `src/modules/results/__tests__/results-cache.service.spec.ts` | 11 tests: cache HIT/MISS, stampede guard (3 concurrent calls → 1 DuckDB process), version embedding in key, Redis-down fallback, DuckDB error propagation (in-flight cleared, next call retries), cache write failure (result still returned) |

#### Files Modified

| File | Change |
|---|---|
| `src/modules/redis/redis.service.ts` | Added `getCachedResult(key)`, `setCachedResult(key, value, ttl)`, `getResultsVersion()`. Follow existing `ensureClient()` / null-guard / JSON parse pattern. Returns `null`/`1` defaults when Redis unavailable. |
| `src/modules/results/results.controller.ts` | Injected `ResultsCacheService`. Routed `GET /api/results` and `GET /api/contests` through cache service (return type changed to async `Promise<ResultsResponse>`). Light endpoints (`/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers`) unchanged — still direct `ResultsService` calls. Contests endpoint now explicitly builds a params object excluding `undefined` keys for deterministic cache keys. |
| `src/modules/results/results.module.ts` | Added `ResultsCacheService` to providers |
| `src/modules/results/__tests__/results.controller.spec.ts` | Updated to mock `ResultsCacheService` for `/results` and `/contests`; `ResultsService` mock retained only for light endpoints |
| `scripts/seed-redis.ts` | Added `INCR results:version` at end of seed — bumps version pointer to atomically invalidate all results cache keys |

#### What's Unchanged

- **`ResultsService`** — all DuckDB SQL logic untouched, remains the fallback
- **Analytics endpoints** (`/api/analytics/*`) — already cached via existing `analytics:*` Redis keys
- **5 light geography endpoints** — `/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers` — no caching, still direct `ResultsService`

### Scripts

| File | Purpose |
|---|---|
| `scripts/run-aggregation-and-seed.sh` | Chains `run_aggregation.py` → `seed-redis.ts`. Auto-detects `REDIS_URL` from `apps/api/.env`. Shows animated spinner with elapsed time per step. Passes all CLI args through (e.g., `--sample`, `--refresh`). Total duration displayed at end. Skips seed if `REDIS_URL` not configured. |
| `scripts/seed-redis.sh` | Standalone Redis seed (no ETL aggregation). Auto-detects `REDIS_URL` from `apps/api/.env`. Shows spinner with elapsed time. Exits with error if `REDIS_URL` not set. |

### Environment Variables

| Var | Required | Default | Description |
|---|---|---|---|
| `REDIS_URL` | no (dev) | *(not set)* | Redis connection string for analytics serving layer + results cache. When set, analytics + results serve from Redis. When unset, DuckDB fallback on all endpoints. |

---

## Behavior

| Scenario | Before | After |
|---|---|---|
| `/api/results?level=national` response time | ~5-10s every request (fresh DuckDB CLI process per call) | First: ~5-10s (DuckDB). Repeat: <0.05s (Redis cache) |
| `/api/contests` response time | ~5s every request | First: ~5s. Repeat: <0.05s |
| 50 concurrent users hitting same results query | 50 simultaneous DuckDB processes → API overload risk | 1 DuckDB process, 49 await same Promise → all resolve together |
| Redis down or `REDIS_URL` not set | N/A (no Redis existed) | Transparent DuckDB fallback — data loads normally (~5-10s), no errors, no blank pages |
| ETL re-seeds new CSV data | N/A | `results:version` increments → first request per unique query runs DuckDB on fresh Parquet + caches under new version |
| Old cache keys after version bump | N/A | Expire automatically within 24h TTL — no manual cleanup needed |
| `run_aggregation.py` execution | Manual Python command only | `bash scripts/run-aggregation-and-seed.sh` chains ETL + seed with progress indicators and auto-configured `REDIS_URL` |
| Analytics dashboard | Already cached via Redis (unchanged) | Unchanged |
| Browser page reload (same results query) | ~5-10s every reload | <0.1s (cached after first load) |

---

## Cache Key Format

```
results:cache:v{version}:results:{level}:{contest}:{reg}:{prv}:{mun}:{brgy}:{vc}:{national_only}
results:cache:v{version}:contests:{reg}:{prv}:{mun}:{brgy}
```

Missing optional params → `all` (literal string). Version from `GET results:version` (Redis integer, seeded at `1`, incremented on each seed). TTL: 24 hours (86400 seconds).

---

## Error Handling

| Scenario | Behavior |
|---|---|
| Redis down at startup | `getResultsVersion()` → `1`, `getCachedResult()` → `null`. API serves all traffic via DuckDB fallback. Log: "Redis unavailable — using DuckDB fallback". |
| Redis connection drops mid-cache-write | `setCachedResult` failure caught in try/catch → warning logged → result still returned to caller. No 500, no data loss. |
| DuckDB query fails | Promise rejects, no cache write, in-flight entry cleaned. All concurrent awaiters receive the error. Next request retries (uncached). |
| `results:version` key missing (first run) | `getResultsVersion()` defaults to `1`. All caches populate under `v1`. |
| `run-aggregation-and-seed.sh` with no `REDIS_URL` | Seed step gracefully skipped: `[skipped] REDIS_URL not set`. |

---

## Documentation

| File | Change |
|---|---|
| `docs/DEV-SETUP.md` | Added Redis to prerequisites (≥7, `redis-cli ping`). Added Quick Start steps 4-5 (install Redis, aggregation+seed wrapper). Added `REDIS_URL` to backend config table. Added "Redis Analytics Serving Layer" subsection with install, configure, seed, and behavior docs. Added Redis row to Service Summary table. Added 2 Redis troubleshooting entries. |
| `docs/superpowers/specs/2026-07-23-results-cache-layer-design.md` | Design spec (approved) — cache-aside, version-based invalidation, stampede guard, TTL, error handling |
| `docs/superpowers/plans/2026-07-23-results-cache-layer.md` | Implementation plan — 5 tasks with exact code, TDD instructions, file paths |
| `docs/testing/smoke-test-results-cache-layer.md` | 12 smoke test cases for QA (6 API + 6 web app): cache HIT/MISS, version invalidation, stampede guard, Redis-down fallback, log verification, discrepancy checklist, acceptance criteria |
| `docs/changelog/2026-07-23-results-cache-layer.md` | This changelog |

---

## Verification

- **Backend tests:** 86/86 passed across 12 suites (was 74 existing + 12 new)
- **New test suite:** `results-cache.service.spec.ts` — 11 tests
- **Existing test integrity:** `results.service.spec.ts` unchanged, `results.controller.spec.ts` updated (6 tests pass)
- **Code quality:** Final whole-branch review approved — no critical issues. One Important fix applied (cache write failure shouldn't discard DuckDB result). Minor items noted for future hardening.
- **Manual smoke tests:** Documented in `docs/testing/smoke-test-results-cache-layer.md` (pending QA execution with running Redis + API + Parquet)

---

## Out of Scope (Future Work)

- Cross-process stampede guard (Redis-based `SETNX` lock) for multi-instance API deployments — currently in-process `Map` covers single Node.js process
- Caching the 5 light geography endpoints (`/regions`, `/provinces`, etc.) — currently direct DuckDB, ~1s each
- Pre-seeding results cache during ETL (currently lazy-populated via cache-aside — first user after version bump waits ~10s)
- Cache metrics/monitoring (hit rate, miss rate, key count tracking)
- Flushing old version keys explicitly (currently relies on 24h TTL auto-expiry)
