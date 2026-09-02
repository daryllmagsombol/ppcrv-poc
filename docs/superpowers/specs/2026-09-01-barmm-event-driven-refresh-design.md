# Design: Event-Driven Auto-Refresh for BARMM Dedicated Contest Pages

Date: 2026-09-01
Status: Approved (approach selection), pending spec review
Scope: BARMM standalone pages only (`/barmm/*` via `dedicated-contest-page.tsx`). `/results` and `/analytics` are out of scope.

## Problem

The six BARMM dedicated contest pages poll `GET /api/results?level=national` every 30 s via
`setInterval` (`apps/web/src/app/(standalone)/barmm/dedicated-contest-page.tsx:146-148`),
regardless of whether new data exists. Updates lag up to 30 s after an ETL run, and every open
page generates continuous request load (Redis cache reads + payload egress) even when nothing
changed.

The exact "data changed" signal already exists: the ETL's final phase (`apps/api/scripts/seed-redis.ts:459-460`)
executes `INCR results:version` on ElastiCache after all Parquet/Redis writes are complete. Nothing
listens to it in real time today.

## Goal

Pages auto-refresh **only when the ETL actually publishes new results** — no polling while idle —
with a fallback that degrades to today's 30 s polling when push is unavailable.

## Chosen Approach

Redis Pub/Sub → Server-Sent Events (SSE). Alternatives rejected:

- **Tiny version-poll endpoint** — still polling; up to 30 s staleness; not event-driven.
- **SNS/EventBridge → API Gateway WebSocket** — new AWS stack (WebSocket API, connection
  management, separate auth) for no benefit, since the API already holds a Redis connection
  and sits behind the same CloudFront/ALB path.

Redis Pub/Sub is preferred over keyspace notifications because explicit `PUBLISH` requires no
ElastiCache parameter-group change (`notify-keyspace-events` defaults to off).

## Architecture

```
ETL Fargate task                     API (Fargate, N tasks)                Browser
run_etl_job.py                       ┌─────────────────────────────┐
  └─ seed-redis.ts                   │ EventsController @Sse()     │  EventSource
      INCR results:version    ─┐     │  /api/events/results        │◄──── /api/events/results
      PUBLISH results:changed ─┼────►│  RedisSubscriber (dup conn) │
                               └────►│  heartbeat every 25 s       │  on "results" event:
                                     └─────────────────────────────┘   refetch /api/results
                                                                       + /api/last-updated
```

### Component 1 — ETL: publish after version bump

`apps/api/scripts/seed-redis.ts` (vendored into the ETL image via `apps/etl/Dockerfile`):

- After `const newVersion = await redis.incr('results:version')`, add
  `await redis.publish('results:changed', String(newVersion))`.
- The publish must complete before `redis.quit()` in the `finally` block (it already will — it is
  awaited inline, not fire-and-forget).
- `ref_load` runs do not execute seed-redis and therefore do not publish — correct, since they
  don't change results data.

### Component 2 — API: SSE endpoint

New file `apps/api/src/modules/results/events.controller.ts`:

- `@Controller()` + `@Sse('api/events/results')`, class-level `@Public()` (the BARMM pages are
  public; matches `ResultsController`'s `@Public()`).
- Returns an RxJS `Observable<MessageEvent>`. Wire contract (named SSE events, so heartbeats
  never trigger client handlers):
  1. Immediately emits `event: results` / `data: {"version":<current>}` with the current
     `results:version` (via `RedisService.getResultsVersion()`), so a client that connects
     mid-stream learns the current state.
  2. Emits the same `results` event whenever a message arrives on the `results:changed`
     Pub/Sub channel.
  3. Emits `event: ping` every 25 s — below the ALB's default 60 s idle timeout — so
     CloudFront/ALB do not cut idle connections. Any bytes over the wire reset the idle timer;
     the client registers a listener only for `results`, so pings are ignored by the UI.
- On connection teardown, remove the observable subscriber (RxJS `interval`/`fromEvent` teardown
  handles this); the shared Redis subscriber connection is **not** per-client — one duplicated
  ioredis connection per API process, fanned out to all connected clients via a RxJS `Subject`.
- No auth, no cookies; CORS is already `origin: true, credentials: true` in `main.ts`.
- CloudFront note: SSE responses must be non-cacheable — the endpoint sets
  `Cache-Control: no-cache` implicitly via Nest (`@Sse` responses are not cached by our
  CloudFront policy, which only caches configured behaviors; TODO: confirm — could not determine
  from source whether the CloudFront default behavior forwards `/api/events/*` without buffering;
  CloudFront does not buffer SSE responses by default).

### Component 3 — RedisService: pub/sub support

`apps/api/src/modules/redis/redis.service.ts`:

- Add a lazily-created duplicate client (`this.client.duplicate()`) used only for
  `subscribe('results:changed')`, plus a method
  `subscribeToResultsChanged(handler: (version: number | null) => void): () => void`
  returning an unsubscribe function.
- Follows the existing graceful-degradation pattern: if `REDIS_URL` is unset or the connection
  fails, the SSE stream simply never receives events (heartbeats still flow), and clients fall
  back to polling. No new failure modes.
- The subscriber client must not be the main client: ioredis connections in subscriber mode
  cannot run `GET`/`SET`.

### Component 4 — Web: EventSource with polling fallback

`apps/web/src/app/(standalone)/barmm/dedicated-contest-page.tsx`:

- On mount: `const es = new EventSource(`${API}/events/results`)`.
  - `es.addEventListener('results', ...)` (not `onmessage` — server uses named events): parse
    `{ version }`; if unchanged from `lastVersionRef`, no-op; otherwise re-run `fetchData()` and
    re-fetch `/api/last-updated` (fixes the existing staleness where the timestamp was fetched
    only once). Also record "last push received" time.
  - `onerror`: start the existing 30 s `setInterval(fetchData)` fallback (if not already running).
  - `onopen`: stop the fallback interval (if running).
  - **No-event safety net:** a 5-minute timer restarts the 30 s polling fallback if no `results`
    event has been received in that window (covers the connected-but-silent case, e.g. API has no
    Redis). Cleared/re-armed on every `results` event.
- `EventSource` auto-reconnects on transient drops, so the error→poll→open→stop cycle gives a
  self-healing hybrid without manual reconnect logic.
- Cleanup on unmount: `es.close()` + clear the interval (both refs).
- Keep the initial mount `fetchData()` as-is.

## Data Flow (happy path)

1. Operator triggers ETL from `/etl-dashboard` → Lambda → Fargate `run_etl_job.py`.
2. Job completes all phases; seed-redis seeds analytics keys, `INCR results:version`,
   inserts `parse_history`, `PUBLISH results:changed <version>`.
3. Every API task's subscriber connection receives the publish; each forwards
   `{ version }` to all connected SSE clients.
4. Each open BARMM page compares the version, refetches results + last-updated, re-renders.
5. Idle time between ETL runs: zero result requests from these pages (only 25 s heartbeats).

## Error Handling

| Failure | Behavior |
|---|---|
| `REDIS_URL` unset (local dev) | SSE endpoint serves heartbeats + initial `results` event (`version: 1`) only; no push ever arrives. The client's 5-minute no-event safety net kicks in → 30 s polling fallback. Same effective behavior as today, plus an open (near-free) SSE connection. |
| Redis connection error in API | Existing warn-log pattern; SSE stream continues without push events; client safety-net polling covers it. |
| ALB idle timeout / connection drop | Heartbeats prevent it; EventSource auto-reconnects if it happens; `onerror` starts polling until `onopen`. |
| ETL fails mid-run | seed-redis never runs → no `INCR`, no `PUBLISH` → no refresh (correct: data didn't change). SNS failure path unchanged. |
| Multiple API tasks behind ALB | Each task has its own subscriber connection; every connected client gets the event regardless of which task it is pinned to. |
| Client tab backgrounded | EventSource stays open; browsers may throttle timers but SSE delivery continues. |

## Testing

Per `AGENTS.md` (mock-based tests in adjacent `__tests__/`, no service required):

- `apps/api/src/modules/results/__tests__/events.controller.spec.ts` — mock `RedisService`:
  initial-version event emission, forwarding of a published version, heartbeat interval
  (fake timers), unsubscribe on teardown.
- `apps/api/src/modules/redis/__tests__/redis.service.spec.ts` (extend or add) —
  `subscribeToResultsChanged` delegates to a duplicate client and returns an unsubscribe fn;
  no-op (empty) when `REDIS_URL` unset.
- `seed-redis.ts` is a standalone script without a test harness today; verify the publish via the
  local E2E run below. TODO: confirm — could not determine from source whether any spec covers
  seed-redis.ts currently.
- Web (`apps/web/**`) has no test framework (excluded from Sonar coverage) — verified via local E2E.

### Local E2E verification (uses `/sample-csv`)

1. `redis-server` (or `docker run -p 6379:6379 redis`) → `REDIS_URL=redis://localhost:6379`.
2. `python3 apps/etl/scripts/run_aggregation.py sample-csv/results.csv sample-csv/precincts.csv apps/etl/output/`
3. `pnpm --filter @pprcv/api start` + `pnpm --filter @pprcv/web dev`; open a `/barmm/*` page.
4. `npx ts-node apps/api/scripts/seed-redis.ts` with `CSV_PATH=sample-csv/results.csv` — page must
   update without polling; network tab shows a single `/api/events/results` connection and one
   refetch burst; no repeated `/api/results` requests while idle.
5. Kill Redis → page must degrade to 30 s polling (network tab shows the familiar interval).
6. Restart Redis + re-run seed → polling stops on next `open`, push resumes.

## Docs to Update (same change set)

- `docs/web.md` §4.2 (endpoint inventory: add `/api/events/results`), §5 (replace "poll every 30 s"
  description), §3.1 tree note.
- `docs/api.md` §4 (add EventsController row), §5 (web consumer table).
- `docs/etl.md` §3 (Redis outputs: add `PUBLISH results:changed`), §8.
- Also fix the known discrepancy: `docs/web.md` §4.2 says `/api/last-updated` returns
  `{ updatedAt }` — actual API returns `{ updatedAt, filename, hash, rowCount, version }`.

## Infra

No Terraform changes. The SSE path is CloudFront → ALB → API on the existing default behavior;
heartbeats keep the ALB idle timeout from firing. `results:changed` is an ephemeral Pub/Sub
channel — no persistence, no new Redis memory.

## Out of Scope

- `/results` and `/analytics` refresh behavior.
- Re-enabling the dormant S3-event ETL trigger (docs/etl.md §4).
- Auth on the SSE endpoint (page is public).
