# Test Transaction Rollback — Test Cleanup Plan

## Status: Planned

## Context

All integration tests (`*.spec.ts`) connect to a **real PostgreSQL database** (not mocked) and perform real INSERTs/UPDATEs without cleanup. This leaves test data in the database (e.g., rows with `scanned_by = 'Test'` and `'Test Controller'` in the `scan_records` table).

### Affected test files

| Test file | Write operations | Tables polluted |
|---|---|---|
| `apps/api/src/modules/scan/__tests__/scan.service.spec.ts` | INSERT | `scan_records` |
| `apps/api/src/modules/scan/__tests__/scan.controller.spec.ts` | INSERT | `scan_records` |
| `apps/api/src/modules/users/__tests__/users.service.spec.ts` | INSERT, UPDATE | `users`, `user_audit_log` |
| `apps/api/src/modules/auth/__tests__/auth.service.spec.ts` | UPDATE (via AuthService), INSERT (via UsersService) | `users`, `user_audit_log` |

## Architecture relevant to the fix

- Each service (`ScanService`, `UsersService`, `AuthService`) creates its own `pg.Pool` in its constructor — **no shared pool via DI**.
- All queries use `this.pool.query()` directly — no query executor abstraction.
- Services expose `getPool(): Pool` for test access.
- `pg`'s `PoolClient.query()` has the **identical call signature** as `Pool.query()`, enabling a transparent swap.

## Chosen approach: PoolClient swap + transaction rollback

Before each test, swap the service's `this.pool` with a `PoolClient` that has `BEGIN` a transaction. All test queries run on that single connection. After the test, `ROLLBACK` and restore the original pool.

### Why this over alternatives

| Option | Downside |
|---|---|
| `afterAll` DELETE by known values | Brittle — new tests with different values leak; could match non-test data |
| Track IDs and DELETE by ID | Requires adding `deleteById` methods to every service |
| **Transaction rollback** | Zero production code changes needed; no cleanup code to maintain |

## Implementation pattern

```typescript
import { Pool, PoolClient } from 'pg';

let originalPool: Pool;
let txClient: PoolClient;

beforeAll(async () => {
  dbAvailable = await isDbReachable();
  if (!dbAvailable) return;
  // ... create testing module, get service(s)
  await service.onModuleInit();   // DDL committed on real pool
  originalPool = service.getPool();
});

beforeEach(async () => {
  if (!dbAvailable) return;
  txClient = await originalPool.connect();
  await txClient.query('BEGIN');
  (service as any).pool = txClient;
});

afterEach(async () => {
  if (!dbAvailable) return;
  await txClient.query('ROLLBACK');
  txClient.release();
  (service as any).pool = originalPool;
});

afterAll(async () => {
  if (!dbAvailable) return;
  await originalPool.end();
});
```

### Per-file specifics

#### `scan.service.spec.ts` — 1 pool
- Wrap `ScanService` pool only.
- Remove: nothing (no existing cleanup).

#### `scan.controller.spec.ts` — 1 pool
- Wrap `ScanService` pool only. Controller uses same service instance — no extra work needed.
- Remove: nothing.

#### `users.service.spec.ts` — 1 pool, remove existing cleanup
- Wrap `UsersService` pool.
- **Remove**: `cleanupUsers` array (`line 31`), `afterAll` DELETE loop (`lines 45-52`), and all `cleanupUsers.push(username)` calls in test bodies.

#### `auth.service.spec.ts` — 2 pools, remove existing cleanup
- Both `AuthService` and `UsersService` have separate pools. Wrap **both** with their own transaction clients.
- **Remove**: `cleanupUsers` array (`line 34`), `afterAll` DELETE loop (`lines 54-61`), and all `cleanupUsers.push(username)` calls in test bodies.

### Why DDL in `beforeAll` is safe

`onModuleInit()` runs `CREATE TABLE IF NOT EXISTS` on the real pool's `query()`, which auto-commits. When `beforeEach` swaps in a transaction client, the tables already exist outside any transaction. Test data (INSERTs/UPDATEs) happens within the per-test transaction and rolls back.

### Edge case: `auth.service.spec.ts` two-pool wrapping

```typescript
let authPool: Pool, usersPool: Pool;
let authClient: PoolClient, usersClient: PoolClient;

beforeEach(async () => {
  if (!dbAvailable) return;
  authClient = await authPool.connect();
  await authClient.query('BEGIN');
  (auth as any).pool = authClient;

  usersClient = await usersPool.connect();
  await usersClient.query('BEGIN');
  (users as any).pool = usersClient;
});

afterEach(async () => {
  if (!dbAvailable) return;
  await authClient.query('ROLLBACK');
  authClient.release();
  (auth as any).pool = authPool;

  await usersClient.query('ROLLBACK');
  usersClient.release();
  (users as any).pool = usersPool;
});
```

## Trigger

Bring this plan up when the user prompts anything related to testing, test cleanup, database testing, or integration tests.

## Tags

testing, database, postgresql, transaction, rollback, cleanup, planned
