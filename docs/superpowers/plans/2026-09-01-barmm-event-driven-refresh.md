# Event-Driven BARMM Page Auto-Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** BARMM dedicated contest pages (`/barmm/*`) refresh via Server-Sent Events only when the ETL publishes new results, with a 30 s polling fallback when push is unavailable.

**Architecture:** The ETL's final phase (`seed-redis.ts`) already bumps `results:version` in Redis; it will additionally `PUBLISH results:changed <version>`. A new NestJS SSE endpoint (`GET /api/events/results`) subscribes to that channel via a dedicated ioredis subscriber connection and forwards named `results` events (plus 25 s `ping` heartbeats) to browsers. The web page replaces its `setInterval` with an `EventSource` hybrid: push events trigger refetch, errors fall back to 30 s polling, a 5-minute no-event safety net covers the connected-but-silent case.

**Tech Stack:** NestJS 11 `@Sse()` + RxJS 7 (both already installed), ioredis 5 pub/sub, plain browser `EventSource` — **no new npm dependencies**.

**Spec:** `docs/superpowers/specs/2026-09-01-barmm-event-driven-refresh-design.md`

## Global Constraints

- pnpm + Turborepo monorepo (pnpm >= 9, node >= 20). Run package commands via `pnpm --filter <pkg> <script>`.
- No new dependencies in any package.json.
- `Number.parseInt()` instead of global `parseInt()`; `node:` prefix for Node builtins; no hex literals in web components (design tokens only) — untouched code keeps existing style.
- Tests: adjacent `__tests__/` directories, `*.spec.ts` naming, mock `ioredis` at module top; run with `pnpm --filter @ppcrv/api test`. `apps/web` has no test framework (excluded from Sonar coverage) — web changes are verified by lint/build + the E2E task.
- Security: never commit secrets; do not read `~/.aws/credentials` or `~/.aws/config` (only `aws sts get-caller-identity --profile ppcrv-prod` if an AWS auth check is ever needed — not required by these tasks).
- Wire contract (locked by spec): SSE events are **named** — `event: results` with `data: {"version":<number>}`, heartbeat `event: ping` with `data: ""`. Clients listen for `results` only.
- Pub/Sub channel name: `results:changed`.

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `apps/api/scripts/seed-redis.ts` | Modify | ETL final phase: publish `results:changed` after `INCR results:version` |
| `apps/api/src/modules/redis/redis.service.ts` | Modify | Pub/sub fan-out: one duplicated subscriber connection, handler set, unsubscribe fns |
| `apps/api/src/modules/redis/__tests__/redis.service.spec.ts` | Modify | Tests for `subscribeToResultsChanged` |
| `apps/api/src/modules/results/events.controller.ts` | Create | `@Sse('api/events/results')`: initial version event, push fan-out, 25 s ping |
| `apps/api/src/modules/results/__tests__/events.controller.spec.ts` | Create | Controller unit tests (fake timers for heartbeat) |
| `apps/api/src/modules/results/results.module.ts` | Modify | Register `EventsController` |
| `apps/web/src/app/(standalone)/barmm/dedicated-contest-page.tsx` | Modify | EventSource hybrid + polling/safety-net fallback |
| `docs/web.md`, `docs/api.md`, `docs/etl.md` | Modify | Document SSE endpoint, publish, page behavior; fix stale `/api/last-updated` response shape in web.md |

---

### Task 1: ETL publishes `results:changed`

**Files:**
- Modify: `apps/api/scripts/seed-redis.ts:459-461`

**Interfaces:**
- Consumes: existing `redis.incr('results:version')` call.
- Produces: Redis `PUBLISH results:changed <version>` (string payload) — the contract Task 2's subscriber and the spec's wire contract depend on.

- [ ] **Step 1: Add the publish after the version bump**

In `apps/api/scripts/seed-redis.ts`, replace:

```ts
    // Bump results cache version — invalidates all results cache keys atomically
    const newVersion = await redis.incr('results:version');
    console.log(`Results cache version bumped to ${newVersion}`);
```

with:

```ts
    // Bump results cache version — invalidates all results cache keys atomically
    const newVersion = await redis.incr('results:version');
    console.log(`Results cache version bumped to ${newVersion}`);

    // Notify connected SSE clients (EventsController) that results changed.
    // Awaited so the publish completes before quit() in the finally block.
    await redis.publish('results:changed', String(newVersion));
    console.log(`Published results:changed ${newVersion}`);
```

- [ ] **Step 2: Type-check the script**

Run: `cd apps/api && npx tsc --noEmit -p tsconfig.json`
Expected: no errors (script is inside the api tsconfig scope).

- [ ] **Step 3: Manual verify with local Redis (optional if no local Redis; covered again in Task 6)**

```bash
redis-server --daemonize yes          # or: docker run -d -p 6379:6379 redis
redis-cli subscribe results:changed   # terminal 2 — leave running
```

Terminal 1 (from repo root):

```bash
REDIS_URL=redis://localhost:6379 CSV_PATH=sample-csv/results.csv \
  npx --prefix apps/api ts-node apps/api/scripts/seed-redis.ts
```

Expected: terminal 2 prints `subscribe results:changed` followed by a message like `"<newVersion>"`. If `redis-cli` unavailable, skip — Task 6 verifies E2E.

- [ ] **Step 4: Commit**

```bash
git add apps/api/scripts/seed-redis.ts
git commit -m "feat(etl): publish results:changed after results:version bump"
```

---

### Task 2: RedisService pub/sub support

**Files:**
- Modify: `apps/api/src/modules/redis/redis.service.ts`
- Test: `apps/api/src/modules/redis/__tests__/redis.service.spec.ts`

**Interfaces:**
- Consumes: ioredis `duplicate()`, `subscribe()`, `on('message')`.
- Produces: `subscribeToResultsChanged(handler: (version: number | null) => void): () => void` — registers a handler invoked with the parsed version (or `null` on non-numeric payload); returns an unsubscribe function. Used by Task 3's `EventsController`.

- [ ] **Step 1: Write the failing tests**

In `apps/api/src/modules/redis/__tests__/redis.service.spec.ts`, add `subscribe: jest.fn().mockResolvedValue(undefined), duplicate: jest.fn(),` to BOTH the module-level `jest.mock('ioredis', ...)` factory object AND the `createMockRedis` factory object. Then append this `describe` block inside the outer `describe('with REDIS_URL')` (after the `getResultsVersion` block):

```ts
    describe('subscribeToResultsChanged', () => {
      let mockSub: any;

      beforeEach(() => {
        mockSub = {
          on: jest.fn(),
          subscribe: jest.fn().mockResolvedValue(undefined),
          quit: jest.fn().mockResolvedValue(undefined),
        };
        (mockRedis as any).duplicate = jest.fn().mockReturnValue(mockSub);
      });

      it('subscribes on a duplicate client and forwards parsed versions', async () => {
        const received: Array<number | null> = [];
        const unsub = service.subscribeToResultsChanged((v) => received.push(v));

        await Promise.resolve(); // flush ensureSubscriber() chain
        expect((mockRedis as any).duplicate).toHaveBeenCalled();
        expect(mockSub.subscribe).toHaveBeenCalledWith('results:changed');

        const messageHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'message',
        )![1] as (channel: string, message: string) => void;
        messageHandler('results:changed', '9');
        expect(received).toEqual([9]);

        unsub();
        messageHandler('results:changed', '10');
        expect(received).toEqual([9]);
      });

      it('forwards null for non-numeric payloads', async () => {
        const received: Array<number | null> = [];
        service.subscribeToResultsChanged((v) => received.push(v));
        await Promise.resolve();

        const messageHandler = mockSub.on.mock.calls.find(
          (c: unknown[]) => c[0] === 'message',
        )![1] as (channel: string, message: string) => void;
        messageHandler('results:changed', 'not-a-number');
        expect(received).toEqual([null]);
      });

      it('registers handler even when subscribe fails (retryable)', async () => {
        mockSub.subscribe = jest.fn().mockRejectedValue(new Error('boom'));
        const received: Array<number | null> = [];
        const unsub = service.subscribeToResultsChanged((v) => received.push(v));
        await Promise.resolve();
        expect(received).toEqual([]); // no events delivered, no throw
        unsub();
      });

      it('quits the subscriber client on module destroy', async () => {
        service.subscribeToResultsChanged(() => {});
        await Promise.resolve();
        await service.onModuleDestroy();
        expect(mockSub.quit).toHaveBeenCalled();
      });
    });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm --filter @ppcrv/api test -- src/modules/redis/__tests__/redis.service.spec.ts`
Expected: FAIL — `subscribeToResultsChanged is not a function`.

- [ ] **Step 3: Implement in RedisService**

In `apps/api/src/modules/redis/redis.service.ts`:

Add a subscriber-channel section after `getResultsVersion()` (before `// --- ETL dashboard (generic reads) ---`), plus new private fields near `private readonly client`:

```ts
  private subscriber: Redis | null = null;
  private subscriberPromise: Promise<void> | null = null;
  private readonly changeHandlers = new Set<(version: number | null) => void>();
```

New methods:

```ts
  // --- Results change pub/sub (SSE push) ---

  /**
   * Register a handler invoked when the ETL publishes `results:changed`.
   * Returns an unsubscribe function. Uses a dedicated duplicate connection —
   * subscriber-mode connections cannot run GET/SET.
   */
  subscribeToResultsChanged(handler: (version: number | null) => void): () => void {
    this.changeHandlers.add(handler);
    void this.ensureSubscriber();
    return () => {
      this.changeHandlers.delete(handler);
    };
  }

  private ensureSubscriber(): Promise<void> {
    if (!this.client) return Promise.resolve();
    if (!this.subscriberPromise) {
      this.subscriberPromise = this.connectSubscriber().catch((err: unknown) => {
        this.logger.warn(
          `Redis subscriber unavailable: ${(err as Error).message} — SSE push disabled, clients fall back to polling`,
        );
        this.subscriberPromise = null; // allow retry on next subscriber
      });
    }
    return this.subscriberPromise;
  }

  private async connectSubscriber(): Promise<void> {
    if (!this.client) return;
    if (this.client.status !== 'ready' && this.client.status !== 'connect') {
      await this.client.connect();
    }
    const sub = this.client.duplicate();
    sub.on('error', (err: Error) =>
      this.logger.warn(`Redis subscriber error: ${err.message}`),
    );
    sub.on('message', (channel: string, message: string) => {
      if (channel !== 'results:changed') return;
      const parsed = Number.parseInt(message, 10);
      const version = Number.isNaN(parsed) ? null : parsed;
      for (const handler of this.changeHandlers) handler(version);
    });
    await sub.subscribe('results:changed');
    this.subscriber = sub;
  }
```

Update `onModuleDestroy`:

```ts
  async onModuleDestroy() {
    if (this.subscriber) {
      await this.subscriber.quit();
    }
    if (this.client) {
      await this.client.quit();
    }
  }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm --filter @ppcrv/api test -- src/modules/redis/__tests__/redis.service.spec.ts`
Expected: PASS (all existing + 4 new tests).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/redis/redis.service.ts apps/api/src/modules/redis/__tests__/redis.service.spec.ts
git commit -m "feat(api): RedisService pub/sub fan-out for results:changed"
```

---

### Task 3: SSE EventsController

**Files:**
- Create: `apps/api/src/modules/results/events.controller.ts`
- Create: `apps/api/src/modules/results/__tests__/events.controller.spec.ts`
- Modify: `apps/api/src/modules/results/results.module.ts`

**Interfaces:**
- Consumes: `RedisService.subscribeToResultsChanged` (Task 2) and `RedisService.getResultsVersion()`.
- Produces: HTTP SSE endpoint `GET /api/events/results` — named events: `results` with `data: {"version":<number>}`; `ping` heartbeat with `data: ""` every 25 s. This is the wire contract Task 4 consumes.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/modules/results/__tests__/events.controller.spec.ts`:

```ts
import { Test } from '@nestjs/testing';
import type { MessageEvent } from '@nestjs/common';
import { EventsController } from '../events.controller';
import { RedisService } from '../../redis/redis.service';

describe('EventsController', () => {
  let controller: EventsController;
  let handlers: Array<(version: number | null) => void>;
  let unsubscribes: jest.Mock[];

  beforeEach(async () => {
    handlers = [];
    unsubscribes = [];
    const redisMock: Partial<RedisService> = {
      getResultsVersion: jest.fn().mockResolvedValue(7),
      subscribeToResultsChanged: jest.fn(
        (handler: (version: number | null) => void) => {
          handlers.push(handler);
          const unsub = jest.fn();
          unsubscribes.push(unsub);
          return unsub;
        },
      ),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [EventsController],
      providers: [{ provide: RedisService, useValue: redisMock }],
    }).compile();

    controller = moduleRef.get<EventsController>(EventsController);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  it('emits an initial results event with the current version', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();

    expect(events[0]).toMatchObject({ type: 'results', data: { version: 7 } });
    sub.unsubscribe();
  });

  it('forwards published versions as results events', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();

    for (const handler of handlers) handler(8);

    expect(events[1]).toMatchObject({ type: 'results', data: { version: 8 } });
    sub.unsubscribe();
  });

  it('unsubscribes the Redis handler on teardown', async () => {
    const sub = controller.results().subscribe();
    await flush();
    expect(unsubscribes).toHaveLength(1);
    expect(unsubscribes[0]).not.toHaveBeenCalled();
    sub.unsubscribe();
    expect(unsubscribes[0]).toHaveBeenCalled();
  });

  it('does not emit after teardown', async () => {
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await flush();
    sub.unsubscribe();

    for (const handler of handlers) handler(9);
    await flush();

    expect(events).toHaveLength(1); // initial event only
  });

  it('emits a ping heartbeat every 25 seconds', async () => {
    jest.useFakeTimers();
    const events: MessageEvent[] = [];
    const sub = controller.results().subscribe((e) => events.push(e));
    await jest.advanceTimersByTimeAsync(0);
    await jest.advanceTimersByTimeAsync(25000);

    const pings = events.filter((e) => e.type === 'ping');
    expect(pings).toHaveLength(1);
    expect(pings[0]).toMatchObject({ type: 'ping', data: '' });
    sub.unsubscribe();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @ppcrv/api test -- src/modules/results/__tests__/events.controller.spec.ts`
Expected: FAIL — cannot resolve `../events.controller`.

- [ ] **Step 3: Implement the controller**

Create `apps/api/src/modules/results/events.controller.ts`:

```ts
import { Controller, MessageEvent, Sse } from '@nestjs/common';
import { Observable } from 'rxjs';
import { Public } from '../auth/public.decorator';
import { RedisService } from '../redis/redis.service';

const HEARTBEAT_INTERVAL_MS = 25000;

@Public()
@Controller()
export class EventsController {
  constructor(private readonly redis: RedisService) {}

  /**
   * Push channel for result changes. Named SSE events only:
   * - `results` — data: {"version":<number>}; emitted once on connect (current
   *   version) and on every ETL publish of `results:changed`.
   * - `ping` — keepalive comment-equivalent every 25 s so the ALB idle timeout
   *   (60 s default) never cuts the connection. Clients never listen for it.
   */
  @Sse('api/events/results')
  results(): Observable<MessageEvent> {
    return new Observable<MessageEvent>((subscriber) => {
      let tornDown = false;
      const teardowns: Array<() => void> = [];

      void this.redis.getResultsVersion().then((version) => {
        if (!tornDown) subscriber.next({ type: 'results', data: { version } });
      });

      teardowns.push(
        this.redis.subscribeToResultsChanged((version) => {
          if (!tornDown) subscriber.next({ type: 'results', data: { version } });
        }),
      );

      const heartbeat = setInterval(() => {
        if (!tornDown) subscriber.next({ type: 'ping', data: '' });
      }, HEARTBEAT_INTERVAL_MS);
      teardowns.push(() => clearInterval(heartbeat));

      return () => {
        tornDown = true;
        for (const teardown of teardowns) teardown();
      };
    });
  }
}
```

Then register it in `apps/api/src/modules/results/results.module.ts` — add the import and controller:

```ts
import { Module } from '@nestjs/common';
import { ResultsController } from './results.controller';
import { EventsController } from './events.controller';
import { ResultsService } from './results.service';
import { ResultsCacheService } from './results-cache.service';

@Module({
  controllers: [ResultsController, EventsController],
  providers: [ResultsService, ResultsCacheService],
})
export class ResultsModule {}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @ppcrv/api test -- src/modules/results/__tests__/events.controller.spec.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/modules/results/events.controller.ts apps/api/src/modules/results/__tests__/events.controller.spec.ts apps/api/src/modules/results/results.module.ts
git commit -m "feat(api): SSE endpoint /api/events/results for results change push"
```

---

### Task 4: Web — EventSource hybrid in DedicatedContestPage

**Files:**
- Modify: `apps/web/src/app/(standalone)/barmm/dedicated-contest-page.tsx:83-154` (refs + `fetchData` effect region)

**Interfaces:**
- Consumes: SSE wire contract from Task 3 (`event: results`, `data: {"version":<number|null>}`; heartbeat `ping` ignored).
- Produces: none (leaf UI change). Existing `fetchData()` behavior and rendering are unchanged.

- [ ] **Step 1: Add refs and extract `fetchLastUpdated`**

Keep the existing `abortRef`/`intervalRef` declarations and add below them (near line 86):

```tsx
  const esRef = useRef<EventSource | null>(null);
  const lastVersionRef = useRef<number | null>(null);
  const lastPushAtRef = useRef<number>(0);
```

Below the existing `fetchData` callback, add:

```tsx
  const fetchLastUpdated = useCallback(async () => {
    try {
      const res = await fetch(`${API}/last-updated`);
      if (!res.ok) return;
      const data = (await res.json()) as { updatedAt: string } | null;
      if (data?.updatedAt) {
        setLastUpdated(new Date(data.updatedAt).toLocaleString());
      }
    } catch {
      // Non-critical metadata; ignore fetch failures.
    }
  }, []);
```

- [ ] **Step 2: Replace the mount effect**

Replace the entire effect block currently at lines 132-154 (from `useEffect(() => {` containing `void fetchData();` through its closing `}, [fetchData]);`) with:

```tsx
  useEffect(() => {
    void fetchData();
    void fetchLastUpdated();

    const startFallback = () => {
      if (intervalRef.current) return;
      intervalRef.current = setInterval(() => void fetchData(), 30000);
    };
    const stopFallback = () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };

    const es = new EventSource(`${API}/events/results`);
    esRef.current = es;

    es.addEventListener('results', (ev) => {
      stopFallback();
      lastPushAtRef.current = Date.now();
      try {
        const data = JSON.parse((ev as MessageEvent).data as string) as {
          version: number | null;
        };
        if (data.version === null || data.version === lastVersionRef.current) return;
        lastVersionRef.current = data.version;
        void fetchData();
        void fetchLastUpdated();
      } catch {
        // Malformed payload — rely on the safety net below.
      }
    });

    // EventSource auto-reconnects: while down we poll, on recovery we stop.
    es.onerror = startFallback;
    es.onopen = stopFallback;

    // Safety net for the connected-but-silent case (e.g. API has no Redis):
    // if no push for 5 minutes, poll every 30 s again until the next event.
    const safetyNet = setInterval(() => {
      if (Date.now() - lastPushAtRef.current > 300000) startFallback();
    }, 60000);

    return () => {
      es.close();
      stopFallback();
      clearInterval(safetyNet);
    };
  }, [fetchData, fetchLastUpdated]);
```

Note: the initial `results` event sets `lastVersionRef` and triggers one refetch on connect — intentional (a single extra fetch), and it re-arms the safety net. The `catch` in the old inline `.then(...)` chain disappears because `fetchLastUpdated` handles errors internally. StrictMode double-mount is safe: cleanup closes the first `EventSource`.

- [ ] **Step 3: Lint and build the web package**

Run: `pnpm --filter @ppcrv/web lint && pnpm --filter @ppcrv/web build`
Expected: both pass (no hex literals, no nested ternaries added; `MessageEvent` is a DOM global type).

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/app/\(standalone\)/barmm/dedicated-contest-page.tsx
git commit -m "feat(web): BARMM pages refresh via SSE push with polling fallback"
```

---

### Task 5: Docs update

**Files:**
- Modify: `docs/web.md`, `docs/api.md`, `docs/etl.md`

**Interfaces:**
- Consumes: implemented endpoints from Tasks 1-4.
- Produces: docs matching the code (repo convention: docs are the system overview).

- [ ] **Step 1: docs/api.md**

§4 — add a row to the ParseHistory/Health table:

```
| GET | `/api/events/results` | `@Public()` | SSE stream — named `results` events (`data: {"version":<n>}`, initial + on every ETL publish) and 25 s `ping` heartbeats; source: Redis pub/sub `results:changed` (`events.controller.ts`) |
```

§5 web-consumer table — add row: `| /api/events/results | dedicated-contest-page.tsx (EventSource, 30 s polling fallback) |`.

- [ ] **Step 2: docs/etl.md**

§3 "Redis" output item — append: after `INCR results:version` the seed script also `PUBLISH results:changed <version>` (`seed-redis.ts`), which the API's SSE endpoint forwards to connected browsers.

- [ ] **Step 3: docs/web.md**

§4.2 endpoint inventory — add row: `| GET /api/events/results (SSE) | dedicated-contest-page.tsx | bare fetch (EventSource) | named `results`/`ping` events |`. Fix the stale response shape: `/api/last-updated` row's response is `{ updatedAt, filename, hash, rowCount, version } | null` (currently says `{ updatedAt } | null`). §5 — replace "BARMM standalone pages poll results every 30 s via `setInterval`" with: BARMM pages open an EventSource to `/api/events/results` and refetch only when the ETL publishes a new `results:changed` version; 30 s polling is a fallback when SSE errors or no event arrives for 5 minutes. §3.1 tree comment `# shared client component (30s polling)` → `# shared client component (SSE push + polling fallback)`.

- [ ] **Step 4: Commit**

```bash
git add docs/web.md docs/api.md docs/etl.md
git commit -m "docs: SSE-driven refresh for BARMM pages + last-updated response shape fix"
```

---

### Task 6: Full verification + local E2E with `/sample-csv`

**Files:** none modified (verification only). Uses repo-root `sample-csv/` per AGENTS requirement.

**Interfaces:**
- Consumes: everything from Tasks 1-5.

- [ ] **Step 1: Full API test suite + build**

Run: `pnpm --filter @ppcrv/api test && pnpm --filter @ppcrv/api build`
Expected: all suites pass, build succeeds.

- [ ] **Step 2: Start local stack**

```bash
redis-server --daemonize yes                     # or docker run -d -p 6379:6379 redis
python3 apps/etl/scripts/run_aggregation.py \
  sample-csv/results.csv sample-csv/precincts.csv apps/etl/output/
pnpm dev                                          # web :3000, api :3001 (separate terminal ok)
```

If `run_aggregation.py` reports import errors, re-run with `PYTHONPATH=apps/etl/src`.

- [ ] **Step 3: Push path verification**

1. Open `https://localhost:3000/barmm/sectoral-youth` (web dev script uses `--experimental-https`).
2. DevTools Network: one pending `/api/events/results` connection; **no** repeating `/api/results` requests while idle.
3. From repo root, re-run the Task 1 seed command (`REDIS_URL=redis://localhost:6379 CSV_PATH=sample-csv/results.csv npx --prefix apps/api ts-node apps/api/scripts/seed-redis.ts`).
   Expected: page refetches `/api/results` + `/api/last-updated` once and re-renders; exactly one burst, then silence again.

- [ ] **Step 4: Fallback verification**

1. `redis-cli shutdown nosave` → within ~30 s the Network tab shows `/api/results` every 30 s (SSE error → polling fallback). Page keeps updating.
2. Restart redis (`redis-server --daemonize yes`) and re-run the seed → page recovers: on SSE `open` the interval stops; next seed pushes an update.
3. With Redis down the whole time and no SSE events for 5 minutes, the safety net keeps the 30 s interval alive (same Network signature as step 1).

- [ ] **Step 5: Final wrap-up**

Run: `git status` — confirm a clean tree (all tasks committed). No further commits needed here.

---

## Self-Review Notes

- **Spec coverage:** seed publish (Task 1), RedisService pub/sub + graceful degradation (Task 2), SSE endpoint with initial event + named `results`/`ping` + 25 s heartbeat (Task 3), EventSource hybrid with error→poll→open→stop and 5-minute safety net (Task 4), docs incl. the known `/api/last-updated` discrepancy fix (Task 5), E2E per spec's testing section using `/sample-csv` (Task 6). Spec's "TODO: confirm CloudFront streaming" is an ops-verification item, not code — left to deployment review, not a task.
- **Type consistency:** `subscribeToResultsChanged(handler: (version: number | null) => void): () => void` used identically in Tasks 2, 3; SSE `results` event payload `{ version: number }` matches web parse `{ version: number | null }` (null-tolerant per spec).
- **No placeholders:** every code step contains complete code.
