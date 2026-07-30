# Smoke Test — Results Cache Layer

**Date:** 2026-07-23
**Scope:** Verify that the Redis-backed results cache layer works correctly end-to-end: API, Redis, Parquet, and Web App.

---

## Data Flow Overview

```
results.csv → run_aggregation.py → Parquet files (apps/etl/output/)
                                     ↓
                              seed-redis.ts → Redis
                                     │
                                     ├── analytics:* keys (geo status, vote share, undervotes)
                                     └── INCR results:version (cache version pointer)
                                     ↓
                              API (localhost:3001)
                                     │
                                     ├── /api/analytics/* → Redis (analytics:* keys)
                                     ├── /api/results     → Redis (results:cache:v{n}:results:*)
                                     └── /api/contests    → Redis (results:cache:v{n}:contests:*)
                                     ↓
                              Web App (localhost:3000/results) → API → Redis / DuckDB fallback
```

**Key behaviors to verify:**

1. **Analytics endpoints** serve from Redis (`analytics:*` keys) when Redis is available; fall back to DuckDB when unavailable.
2. **Results/contests endpoints** use cache-aside: first request runs DuckDB and stores in Redis (`results:cache:v{n}:*`), subsequent requests hit Redis directly.
3. **Stampede guard**: concurrent identical requests share one DuckDB process.
4. **Version-based invalidation**: after re-seeding, `results:version` increments, all old cache keys become unreachable (expire via 24h TTL), first request after bump rebuilds from fresh Parquet.
5. **Graceful degradation**: Redis down = transparent DuckDB fallback, no errors.

---

## Prerequisites

| Requirement | Check |
|---|---|
| Redis installed and running | `redis-cli ping` → PONG |
| API running on port 3001 | `curl http://localhost:3001/api/regions` returns JSON |
| Web app running on port 3000 | `http://localhost:3000/results` loads in browser |
| Parquet data in `apps/etl/output/` | `ls apps/etl/output/national/*.parquet` lists files |
| `REDIS_URL` set in `apps/api/.env` | `grep REDIS_URL apps/api/.env` shows `redis://localhost:6379` |
| Redis seeded (run at least once) | `bash scripts/seed-redis.sh` |

---

## API Smoke Tests

### TC-1: Redis connectivity

| Step | Action | Expected |
|---|---|---|
| 1 | Run `redis-cli ping` | PONG |

---

### TC-2: Redis seeded (analytics keys)

| Step | Action | Expected |
|---|---|---|
| 1 | Run `redis-cli DBSIZE` | 50,000+ keys |
| 2 | Run `redis-cli KEYS "analytics:geo:regions"` | `analytics:geo:regions` |
| 3 | Run `redis-cli HGETALL "analytics:geo:regions" \| head -5` | Region names with JSON data (e.g., `NCR → {"name":"NCR",...}`) |

---

### TC-3: Version pointer exists

| Step | Action | Expected |
|---|---|---|
| 1 | Run `redis-cli GET results:version` | Returns a number (e.g., `"1"`, `"2"`, etc.) |
| 2 | If returns `(nil)`, seed was never run or version not bumped | Re-run `bash scripts/seed-redis.sh` |

---

### TC-4: Analytics via Redis

| Step | Action | Expected |
|---|---|---|
| 1 | `curl -s -o /dev/null -w "%{time_total}s\n" "http://localhost:3001/api/analytics/geography"` | < 0.05s (Redis hit) |
| 2 | Check API startup logs | `Redis available — serving analytics from Redis` |
| 3 | Stop API, comment out `REDIS_URL` in `.env`, restart API | API logs show `using DuckDB fallback` |
| 4 | Repeat step 1 | Noticeably slower (hundreds of ms) |
| 5 | Re-add `REDIS_URL`, restart API | |

---

### TC-5: Results cache — first vs repeat hit

| Step | Action | Expected |
|---|---|---|
| 1 | `curl -s -o /dev/null -w "%{time_total}s\n" "http://localhost:3001/api/results?level=national"` | ~5-10s (first time / cache miss) |
| 2 | Check API logs during step 1 | `Cache MISS: results:cache:v{n}:results:national:... — querying DuckDB` |
| 3 | Run the same curl command again immediately | < 0.05s (cache hit) |
| 4 | Check API logs during step 3 | `Cache HIT: results:cache:v{n}:results:national:...` |
| 5 | Verify the cache key in Redis: `redis-cli KEYS "results:cache:*:national:*"` | At least one matching key |

Repeat steps 1-5 with other query combinations:
- `/api/results?level=region&reg=NCR`
- `/api/results?level=national&contest=00399000`
- `/api/contests`
- `/api/contests?reg=NCR`

---

### TC-6: Version invalidation (after re-seed)

| Step | Action | Expected |
|---|---|---|
| 1 | Note current version: `redis-cli GET results:version` | e.g., `"2"` |
| 2 | Note current cached keys: `redis-cli KEYS "results:cache:v$(redis-cli GET results:version | tr -d '\n'):*"` | List of keys (should exist) |
| 3 | Run `bash scripts/seed-redis.sh` | Logs: `Results cache version bumped to 3` |
| 4 | Verify version incremented: `redis-cli GET results:version` | `"3"` |
| 5 | Hit results endpoint: `curl -s -o /dev/null -w "%{time_total}s\n" "http://localhost:3001/api/results?level=national"` | ~5-10s (cache MISS — new version) |
| 6 | Check API logs | `Cache MISS: results:cache:v3:results:national:...` |
| 7 | Repeat same curl | < 0.05s (Cache HIT on v3) |
| 8 | Check old version keys still exist: `redis-cli KEYS "results:cache:v2:*" \| wc -l` | Should still exist (expire within 24h TTL) |

---

## Web App Smoke Tests

### TC-W1: Results page loads and displays data

| Step | Action | Expected |
|---|---|---|
| 1 | Open browser to `http://localhost:3000/results` | Page loads with no errors |
| 2 | Observe the Region dropdown | Lists regions (e.g., NCR, CAR, Region I) |
| 3 | Select a Region | Province dropdown populates |
| 4 | Select a Province | Municipality dropdown populates |
| 5 | Continue to Barangay / Voting Center if desired | Cascade works end-to-end |
| 6 | Click a contest category tab (e.g., Senator) | Candidate list with names, parties, votes, percentages |

---

### TC-W2: Cache hit on page reload (performance difference)

| Step | Action | Expected |
|---|---|---|
| 1 | Open browser DevTools → Network tab. Clear the list. | |
| 2 | Navigate to a specific results view (e.g., select Region = NCR) | First load: `/api/results` request shows ~5-10s in Network tab |
| 3 | Note the load time | e.g., 8.5s |
| 4 | Refresh the browser page (Cmd+R) | Wait for reload |
| 5 | Observe the `/api/results` request in Network tab | Second load: < 100ms (cached). Time should be dramatically faster. |
| 6 | Refresh again | Still < 100ms |

---

### TC-W3: Browser network tab — cache hit/miss patterns

| Step | Action | Expected |
|---|---|---|
| 1 | Open DevTools → Network tab. Clear the list. | |
| 2 | Click through 3 different geographic filters (e.g., NCR → Region I → CAR) | 3 `/api/results` requests |
| 3 | Observe Network tab timings | First query per unique filter: ~5-10s. Repeat same filter: < 100ms |
| 4 | Clear Network tab, click back to a previously visited filter | < 100ms (cached from earlier visit) |

---

### TC-W4: Multiple tabs — stampede guard

| Step | Action | Expected |
|---|---|---|
| 1 | Get current version: `redis-cli GET results:version` | e.g., `"3"` |
| 2 | Delete version-specific keys to force cache miss: `redis-cli KEYS "results:cache:v3:*" \| xargs redis-cli DEL` | Old cache cleared |
| 3 | Open 3 browser tabs to `http://localhost:3000/results` (national level, same query) | |
| 4 | Reload all 3 tabs as close to simultaneously as possible | Use Cmd+R on each tab in quick succession |
| 5 | Watch API console logs | Only ONE `Cache MISS` log entry should appear. The other two should show `Stampede guard: dedup in-flight request` |
| 6 | All 3 tabs should load successfully with the same data | All 3 tabs show candidate results |

---

### TC-W5: After re-seed — fresh data visible in web app

| Step | Action | Expected |
|---|---|---|
| 1 | Open web app, navigate to national results. Note some vote counts (e.g., top candidate votes). | Current data visible |
| 2 | Run `bash scripts/run-aggregation-and-seed.sh` with a new CSV (or `--refresh` with same CSV) | ETL + seed completes, version bumped |
| 3 | Refresh the web app page (Cmd+R). Observe Network tab. | First `/api/results` call after bump: ~5-10s (cache MISS, rebuilds). Second+ calls: < 100ms |
| 4 | Verify data matches new CSV | Vote counts reflect the fresh data |

---

### TC-W6: Redis-down fallback (web app still works)

| Step | Action | Expected |
|---|---|---|
| 1 | Open web app, confirm results load via Redis (fast) | Normal behavior |
| 2 | Stop Redis: `brew services stop redis` | |
| 3 | Refresh the web app page | Page still loads with results data. Each `/api/results` call takes ~5-10s (DuckDB fallback). No errors or blank pages. |
| 4 | Navigate to a different geography filter | Still loads (slower), no errors |
| 5 | Start Redis: `brew services start redis` | |
| 6 | Refresh page again | Back to < 100ms (cache rebuilt) |
| 7 | Verify API logs never show crashed/500 errors during the Redis-down window | All requests completed successfully |

---

## Log Verification

Monitor the API console (terminal running `npm run dev` in `apps/api/`) for these log patterns:

| Log pattern | Meaning | When to see it |
|---|---|---|
| `Redis client created (will connect lazily)` | REDIS_URL is set, Redis client instantiated | API startup |
| `REDIS_URL not set — analytics will use DuckDB fallback` | REDIS_URL missing from .env | API startup (wrong config) |
| `Redis available — serving analytics from Redis` | Redis connected, analytics use Redis | API startup (correct config) |
| `Redis unavailable — using DuckDB fallback` | Redis not reachable, using DuckDB for analytics | API startup (Redis down) |
| `Cache HIT: results:cache:v{n}:...` | Request served from Redis cache | Second+ identical request |
| `Cache MISS: results:cache:v{n}:... — querying DuckDB` | First request for this query+version, DuckDB runs | First request per unique query per version |
| `Stampede guard: dedup in-flight request for results:cache:v{n}:...` | Concurrent identical request sharing in-flight DuckDB call | Multiple simultaneous users |
| `Cache write failed for results:cache:v{n}:...` | Redis SET failed but result still returned (best-effort) | Redis connection issue mid-write (rare) |
| `Results cache version bumped to N` | Seed script completed, cache version incremented | End of seed-redis.ts run |
| `Failed to query election results` | DuckDB CLI crashed or Parquet missing | Corrupt data or wrong path |

---

## Discrepancy Checklist

| Symptom | Likely cause | Fix |
|---|---|---|
| Cache MISS every time, never HIT | `results:version` key missing or Redis can't persist | Check `redis-cli GET results:version`. Re-run `bash scripts/seed-redis.sh` |
| Results page shows old data after re-seed | Version pointer not bumped | Run `redis-cli INCR results:version` manually and refresh page |
| Results page takes ~10s every request, even on reload | Redis not running or `REDIS_URL` not set | `redis-cli ping`. Check `apps/api/.env` for `REDIS_URL`. Restart API |
| All `/api/results` return empty `contests: []` | Redis running but Parquet missing or wrong path | Check `ls apps/etl/output/national/*.parquet`. Verify `PARQUET_BASE_PATH` |
| Analytics endpoints return empty data | Seed not run, or analytics keys missing | Run `bash scripts/seed-redis.sh` |
| Error 500 on results page | DuckDB process crash or Parquet corruption | Check API console for "Failed to query election results" |
| Multiple tabs all show ~10s load simultaneously | Stampede guard not working (shared Promise not deduping) | Check API logs for "dedup in-flight request". If absent, check `ResultsCacheService` injection |
| `redis-cli` returns `Could not connect to Redis` | Redis service not started | `brew services start redis` |
| API logs say "Redis unavailable" but Redis is running | `REDIS_URL` not set or wrong URL | Verify `grep REDIS_URL apps/api/.env` shows `redis://localhost:6379` |
| Old cache keys accumulating (version never cleans up) | Normal — TTL is 24h. Keys from more than 24h ago lingering? | Check `redis-cli TTL "results:cache:v{old}:..."` — should show remaining seconds. If keys exist beyond 24h, Redis eviction policy may need review |

---

## Acceptance Criteria (QA Sign-off)

- [ ] `redis-cli ping` → PONG
- [ ] `redis-cli GET results:version` returns a numeric value
- [ ] `redis-cli DBSIZE` shows 50,000+ keys (analytics seeded)
- [ ] API startup log: "Redis available — serving analytics from Redis"
- [ ] API startup log: no "Redis unavailable" or "REDIS_URL not set" warnings
- [ ] First `/api/results?level=national` → "Cache MISS" in logs, ~5-10s response time
- [ ] Second `/api/results?level=national` → "Cache HIT" in logs, < 0.1s response time
- [ ] First `/api/contests` → "Cache MISS" in logs
- [ ] Second `/api/contests` → "Cache HIT" in logs
- [ ] Web app results page loads and displays candidate data with percentages
- [ ] Web app page reload (same query) is noticeably faster than first load (< 1s vs ~5-10s)
- [ ] Browser DevTools Network tab confirms `/api/results` requests < 100ms on cache hit
- [ ] Stopping Redis (`brew services stop redis`) does not break the web app — data still loads successfully (slower)
- [ ] Restarting Redis and refreshing restores fast cache behavior
- [ ] After `bash scripts/seed-redis.sh`, `redis-cli GET results:version` increments
- [ ] After version bump, first results request shows "Cache MISS" (fresh data)
- [ ] After version bump, second results request shows "Cache HIT" (cached fresh data)
- [ ] Multiple browser tabs loading same results simultaneously show only one "Cache MISS" log entry
- [ ] No 500 errors or blank pages during any test scenario
