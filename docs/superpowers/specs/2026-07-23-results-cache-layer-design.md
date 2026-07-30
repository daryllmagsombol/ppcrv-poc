# Results Cache Layer — Cache-Aside with Version-Based Invalidation

**Date:** 2026-07-23
**Status:** Approved
**Scope:** Add Redis caching to `/api/results` and `/api/contests` endpoints to prevent DuckDB overload under concurrent traffic.

---

## Problem

The `/api/results` endpoint spawns a **new DuckDB CLI process** (`execFileSync`) for every request and re-scans Parquet files from disk (~10s per query at heavy levels). The `/api/contests` endpoint has a similar cost (~5s). Under concurrent traffic — especially during election night when many users view the same results simultaneously — multiple DuckDB processes fork in parallel, overwhelming the API and degrading or crashing the system.

The analytics endpoints (`/api/analytics/*`) already have Redis caching, but the results page has no caching at all.

## Goal

Cache `/api/results` and `/api/contests` responses in Redis so that:

1. The first request for a unique query pays the DuckDB cost (~5-10s).
2. All subsequent requests for the same query return instantly from Redis (sub-millisecond).
3. Concurrent identical requests share a single DuckDB process (no stampede).
4. After ETL re-runs with new CSV data, users see fresh results immediately — no stale data.
5. During ETL aggregation, users continue to see the previous cached results without interruption.

---

## Architecture

```
User → ResultsController → ResultsCacheService → ResultsService (DuckDB)
                                    ↓
                              Redis (results:cache:v{version}:...)
```

A new `ResultsCacheService` sits between `ResultsController` and the existing `ResultsService`. It checks Redis first; on a miss, it delegates to `ResultsService` (DuckDB), caches the result, and returns it. Concurrent identical requests share a single in-flight Promise (stampede guard).

The existing `ResultsService` is unchanged — it remains the DuckDB fallback when Redis is unavailable.

---

## Components

### 1. ResultsCacheService (new)

**File:** `apps/api/src/modules/results/results-cache.service.ts`

Wraps `ResultsService.getResults()` and `ResultsService.getContests()`:

```typescript
@Injectable()
export class ResultsCacheService {
  private readonly logger = new Logger(ResultsCacheService.name);
  private inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly results: ResultsService,
    private readonly redis: RedisService,
  ) {}

  async getResults(dto: ResultQueryDto): Promise<ResultsResponse> {
    const version = await this.redis.getResultsVersion();
    const key = this.buildResultsKey(version, dto);
    return this.getOrCompute(key, () => this.results.getResults(dto));
  }

  async getContests(params: ContestParams): Promise<ContestInfo[]> {
    const version = await this.redis.getResultsVersion();
    const key = this.buildContestsKey(version, params);
    return this.getOrCompute(key, () => this.results.getContests(params));
  }

  private async getOrCompute<T>(key: string, compute: () => Promise<T>): Promise<T> {
    // 1. Stampede guard — if an identical query is already in-flight, await it
    if (this.inflight.has(key)) {
      this.logger.log(`Cache stampede guard: dedup in-flight request for ${key}`);
      return this.inflight.get(key)!;
    }

    const promise = (async () => {
      // 2. Check Redis cache
      const cached = await this.redis.getCachedResult(key);
      if (cached) {
        this.logger.log(`Cache HIT: ${key}`);
        return cached;
      }

      // 3. Cache miss — run DuckDB
      this.logger.log(`Cache MISS: ${key} — querying DuckDB`);
      const result = await compute();

      // 4. Store in Redis with 24h TTL
      await this.redis.setCachedResult(key, result, 86400);
      return result;
    })();

    this.inflight.set(key, promise);
    promise.finally(() => this.inflight.delete(key));
    return promise;
  }

  private buildResultsKey(version: number, dto: ResultQueryDto): string {
    const parts = [
      dto.level || 'all',
      dto.contest || 'all',
      dto.reg || 'all',
      dto.prv || 'all',
      dto.mun || 'all',
      dto.brgy || 'all',
      dto.vc || 'all',
      dto.national_only || 'all',
    ];
    return `results:cache:v${version}:results:${parts.join(':')}`;
  }

  private buildContestsKey(version: number, params: ContestParams): string {
    const parts = [
      params.reg || 'all',
      params.prv || 'all',
      params.mun || 'all',
      params.brgy || 'all',
    ];
    return `results:cache:v${version}:contests:${parts.join(':')}`;
  }
}
```

#### In-flight Map (stampede guard)

- **Type:** `Map<string, Promise<unknown>>`
- **Key:** Full cache key (version + query hash)
- **Lifecycle:** Set when a DuckDB query starts, deleted on resolution (finally block)
- **Scope:** Single API process (NestJS runs as one Node.js process)
- **Behavior:** When 50 users hit the same query simultaneously after a version bump, only one DuckDB process spawns. All 50 await the same Promise and resolve together.

### 2. Cache Key Format

**Results:**
```
results:cache:v{version}:results:{level}:{contest}:{reg}:{prv}:{mun}:{brgy}:{vc}:{national_only}
```

**Contests:**
```
results:cache:v{version}:contests:{reg}:{prv}:{mun}:{brgy}
```

**Missing optional params** → `all` (literal string). This keeps the key deterministic regardless of which params are provided.

**Example:**
```
results:cache:v6:results:national:all:all:all:all:all:all:all
results:cache:v6:results:region:all:NCR:all:all:all:all:all
results:cache:v6:contests:NCR:all:all:all
```

### 3. Version Pointer

**Redis key:** `results:version`
**Type:** Redis integer (incremented via `INCR`)
**Default:** `1` (if key doesn't exist, `GET` returns null → default to `1`)

The version is read once per request via `GET results:version`. This is a single sub-millisecond Redis command — negligible overhead.

### 4. TTL

**24 hours (86400 seconds)** — set on every cached result key.

Purpose: cleanup of old version keys after a version bump. When `results:version` increments from `v5` to `v6`, all `results:cache:v5:*` keys are no longer accessed. They expire automatically within 24h, freeing Redis memory.

During election night with frequent CSV updates (every few minutes/hours), old versions pile up briefly then clean themselves — no manual intervention needed.

### 5. RedisService Extensions

**File:** `apps/api/src/modules/redis/redis.service.ts`

Three new methods added to the existing `RedisService`:

```typescript
// --- Results Cache ---

async getCachedResult(key: string): Promise<any | null> {
  const c = await this.ensureClient();
  if (!c) return null;
  const raw = await c.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    this.logger.warn(`Failed to parse cached result for key "${key}"`);
    return null;
  }
}

async setCachedResult(key: string, value: any, ttlSeconds: number): Promise<void> {
  const c = await this.ensureClient();
  if (!c) return;
  await c.set(key, JSON.stringify(value), 'EX', ttlSeconds);
}

async getResultsVersion(): Promise<number> {
  const c = await this.ensureClient();
  if (!c) return 1;
  const raw = await c.get('results:version');
  if (!raw) return 1;
  return parseInt(raw, 10);
}
```

These reuse the existing `ensureClient()` / lazy-connect pattern. When Redis is unavailable (`REDIS_URL` not set or connection fails), `getCachedResult` returns null and `getResultsVersion` returns `1` — the cache layer degrades transparently to DuckDB.

### 6. ResultsController Changes

**File:** `apps/api/src/modules/results/results.controller.ts`

Swap the injected service for the two cached endpoints:

```typescript
// Before:
constructor(private readonly results: ResultsService) {}

@Get('results')
getResults(@Query() dto: ResultQueryDto) {
  return this.results.getResults(dto);
}

@Get('contests')
getContests(@Query() params) {
  return this.results.getContests(params);
}

// After:
constructor(
  private readonly resultsCache: ResultsCacheService,
  private readonly results: ResultsService,  // kept for light endpoints
) {}

@Get('results')
getResults(@Query() dto: ResultQueryDto) {
  return this.resultsCache.getResults(dto);
}

@Get('contests')
getContests(@Query() params) {
  return this.resultsCache.getContests(params);
}
```

The 5 light endpoints (`/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers`) stay on `ResultsService` directly — no caching, no change.

### 7. ResultsModule Changes

**File:** `apps/api/src/modules/results/results.module.ts`

```typescript
@Module({
  imports: [RedisModule],
  controllers: [ResultsController],
  providers: [ResultsService, ResultsCacheService],
})
export class ResultsModule {}
```

`RedisModule` is `@Global()`, so explicit import isn't strictly required — included for clarity.

### 8. Seed Script Change

**File:** `apps/api/scripts/seed-redis.ts`

At the end of `main()`, after all analytics keys are loaded, bump the results version:

```typescript
// Bump results cache version — invalidates all results cache keys atomically
const newVersion = await redis.incr('results:version');
console.log(`Results cache version bumped to ${newVersion}`);
```

This is the atomic cutover — one Redis command, instant. The `run-aggregation-and-seed.sh` wrapper script needs no changes — the version bump happens inside `seed-redis.ts`.

---

## Data Flow

### During ETL aggregation (users active)

```
User → ResultsCacheService → GET results:version → "v5"
     → GET results:cache:v5:results:national:all:...:all
     → Cache HIT (from previous warm cache) → return cached data
     → Users see old data throughout ETL ✓
```

### After ETL + seed completes

```
seed-redis.ts → INCR results:version → "v6"

First user → GET results:version → "v6"
           → GET results:cache:v6:results:national:... → MISS
           → Stampede guard: stores Promise in inflight map
           → DuckDB query (~10s)
           → SET results:cache:v6:... (24h TTL)
           → return fresh data
           → Delete from inflight map

Users 2-50 (concurrent) → GET results:version → "v6"
           → GET results:cache:v6:... → MISS
           → Stampede guard: finds in-flight Promise → awaits it
           → All 50 users resolve together when DuckDB finishes
           → Only ONE DuckDB process ran ✓

Users 51+ → GET results:version → "v6"
           → GET results:cache:v6:... → HIT
           → return fresh data (instant) ✓
```

### Old version cleanup

```
results:cache:v5:* keys → TTL expires within 24h → auto-deleted by Redis
Redis memory freed — no manual cleanup needed ✓
```

---

## Edge Cases

| Scenario | Behavior |
|---|---|
| Redis down | `getCachedResult` returns null, `getResultsVersion` returns `1`, falls through to DuckDB transparently. Users see results (slower). |
| Version pointer missing (first run) | `getResultsVersion` defaults to `1`. First request misses, runs DuckDB, caches under `v1`. |
| DuckDB query fails | Promise rejects, no cache write, in-flight entry cleaned via `finally`. All awaiting users get the error. Next request retries. |
| TTL expires mid-traffic | Natural cache miss → single DuckDB rebuild (stampede guard ensures one process). |
| Results CSV unchanged between re-seeds | Version still increments. Old keys expire, new keys rebuild. Brief first-user delay per query — acceptable, correct. |
| Multiple API processes | Stampede guard covers single-process dedup. Cross-process dedup requires Redis-based `SETNX` lock (future enhancement, out of scope for now). |
| Same query different param order | Key builder uses fixed field order, so params produce the same key regardless of query string order. |

---

## Files Changed

| File | Change |
|---|---|
| `apps/api/src/modules/results/results-cache.service.ts` | **New** — cache-aside + stampede guard |
| `apps/api/src/modules/results/results.controller.ts` | Inject `ResultsCacheService` for `/results` + `/contests` |
| `apps/api/src/modules/results/results.module.ts` | Add `ResultsCacheService` to providers |
| `apps/api/src/modules/redis/redis.service.ts` | Add `getCachedResult`, `setCachedResult`, `getResultsVersion` |
| `apps/api/scripts/seed-redis.ts` | Add `INCR results:version` at end |
| `apps/api/src/modules/results/__tests__/results-cache.service.spec.ts` | **New** — tests for cache hit/miss/stampede/fallback |
| `apps/api/src/modules/results/__tests__/results.controller.spec.ts` | Update — mock `ResultsCacheService` instead of `ResultsService` |

### What's NOT changing

- `ResultsService` SQL logic — untouched, still works as DuckDB fallback
- The 5 light endpoints (`/regions`, `/provinces`, `/municipalities`, `/barangays`, `/voting-centers`) — no caching
- Analytics endpoints (`/api/analytics/*`) — already cached via existing Redis layer
- `run_aggregation.py` — no changes
- `run-aggregation-and-seed.sh` + `seed-redis.sh` — no changes (version bump is inside `seed-redis.ts`)

---

## Testing

### Unit tests (`results-cache.service.spec.ts`)

1. **Cache hit** — Redis returns cached value, DuckDB not called
2. **Cache miss** — Redis returns null, DuckDB called, result cached in Redis
3. **Stampede guard** — Two concurrent identical requests, DuckDB called once, both get same result
4. **Version in key** — Different versions produce different keys
5. **Redis down** — `getResultsVersion` returns `1`, `getCachedResult` returns null, DuckDB called, result returned (no crash)
6. **DuckDB error** — Promise rejects, no cache write, in-flight cleaned, error propagated

### Existing tests

- `results.service.spec.ts` — unchanged, still tests DuckDB logic directly
- `results.controller.spec.ts` — update to mock `ResultsCacheService` instead of `ResultsService`