# Changelog: Non-blocking DuckDB + Geography Cache

**Branch:** `feature/results-cache-optimization`
**Date:** 2026-08-07

## Summary

Replaced synchronous `execFileSync` DuckDB calls with async `execFile` (promisified) across `ResultsService`, unblocking the Node.js event loop. Added Redis cache-aside layer to 5 geography endpoints (`/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers`), eliminating 1-9s DuckDB queries on repeat dropdown navigation. Stampede guard now effective — concurrent identical requests share a single DuckDB query.

---

## Changes

### API (`apps/api/`)

#### Files Modified

| File | Change |
|---|---|
| `src/modules/results/results.service.ts` | Replaced `execFileSync` → `promisify(execFile)` in `queryResults`, `getContestsByGeography`, and `getDistinctValues`. All three methods are now `async`. DuckDB child process no longer blocks the event loop. |
| `src/modules/results/results-cache.service.ts` | Added `getGeoDistinct(level, column, parents?)` — cache-aside wrapper using `getOrCompute`. Added `buildGeoKey(version, level, parents)` — produces keys `results:cache:v{version}:geo:{level}:{reg}:{prv}:{mun}:{brgy}` with missing geo values defaulting to `'all'`. |
| `src/modules/results/results.controller.ts` | All 5 geography endpoints (`getRegions`, `getProvinces`, `getMunicipalities`, `getBarangays`, `getVotingCenters`) now route through `resultsCache.getGeoDistinct` instead of `resultsService.getDistinctValues` directly. |
| `src/modules/results/__tests__/results-cache.service.spec.ts` | Added `getDistinctValues` to mock type. Added 4 geo cache tests: cache HIT (DuckDB not called), cache MISS (DuckDB called + stored), different parents produce different keys, no parents produces all-`all` markers. |
| `src/modules/results/__tests__/results.controller.spec.ts` | Updated 5 geography endpoint tests to mock `getGeoDistinct` (via `mockResolvedValue`) with correct signature expectations. Voting-centers validation test updated to `await expect(...).rejects.toThrow(...)`. |
| `src/modules/results/__tests__/results.service.spec.ts` | `getDistinctValues` invalid-level test updated to async `await expect(...).rejects.toThrow(...)`. |

#### What's Unchanged

- **`seed-redis.ts`** — no changes (geography caches are lazy-fill, consistent with existing contests/results pattern)
- **`getOrCompute` stampede guard** — no code changes; `inflight` Map deduplication now actually works since the event loop is no longer blocked
- **Cache invalidation** — automatic via existing `results:version` bump in seed-redis; no new invalidation logic
- **TTL** — 24 hours (86400 seconds), consistent with contests/results caching

### Cache Key Format (new)

```
results:cache:v{version}:geo:{level}:{reg}:{prv}:{mun}:{brgy}
```

Missing optional params → `'all'` (literal string).

| Endpoint | Key example |
|---|---|
| `/regions` | `results:cache:v3:geo:region:all:all:all:all` |
| `/.../:reg/provinces` | `results:cache:v3:geo:province:BARMM:all:all:all` |
| `/.../:prv/municipalities` | `results:cache:v3:geo:municipality:BARMM:MAGUINDANAO DEL NORTE:all:all` |
| `/.../:mun/barangays` | `results:cache:v3:geo:barangay:BARMM:MAGUINDANAO DEL NORTE:BARIRA:all` |
| `/.../voting-centers` | `results:cache:v3:geo:precinct:BARMM:MAGUINDANAO DEL NORTE:BARIRA:Barangay 1` |

---

## Behavior

| Scenario | Before | After |
|---|---|---|
| `contests?...&mun=BARIRA` (cache HIT, concurrent with barangays DuckDB) | 8-10s (event loop blocked by `execFileSync`) | **~50ms** |
| `.../barangays` (repeat navigation) | 7.9-8.8s every time (uncached DuckDB) | **~5ms** (cached after first call) |
| `.../provinces` (repeat navigation) | 0.9-1.1s every time | **~5ms** (cached after first call) |
| `.../municipalities` (repeat navigation) | 0.9-1.7s every time | **~5ms** (cached after first call) |
| Full BARIRA drill-down (warm) | ~17s (blocked + uncached geography) | **~60ms** |
| 2 identical uncached requests concurrently | 2× DuckDB processes (event loop blocked, no dedup) | 1× DuckDB process (stampede guard dedup) |

---

## Verification

- **Backend tests:** 254/254 passed across 21 suites (was 250, +4 new geo cache tests)
- **Results module tests:** 49/49 passed across 3 suites (was 45, +4 tests)
- **HAR validation:** Contests cache HITs for BARIRA dropped from 8-10s to 57ms. Geography endpoints immediately benefit on repeat drill-down.

---

## Out of Scope (Future Work)

- Pre-seeding geography caches during ETL (seed-redis.ts) — currently lazy-populated on first request after version bump
- Voting-center cache keys use long names; monitor Redis DBSIZE if storage becomes a concern
- `AnalyticsService` and `ScanService` still use `execFileSync` — not blocking the results page, but would benefit from async conversion
