# SonarQube Quality Gate Guidelines

Rules that have caused quality gate failures and how to avoid them.

---

## Coverage

### 0% Coverage on New Code

**Detection:** Coverage on new code < 80%

**Root causes:**
- Tests do not generate coverage reports (no `--coverage` flag)
- Tests skip silently in CI (integration tests without required services like PostgreSQL)
- Frontend code has no testing framework at all

**Fix:**
- Ensure `jest --coverage` is in the test script
- Write mock-based unit tests for modules that require external services (pg, ioredis, duckdb, etc.)
- Exclude untestable files from coverage: `-Dsonar.coverage.exclusions=apps/web/**`

### Files excluded from coverage

| Pattern | Reason |
|---------|--------|
| `apps/web/**` | No frontend testing framework |
| `apps/api/src/main.ts` | NestJS bootstrap |
| `apps/api/src/app.module.ts` | NestJS module wiring |
| `apps/api/src/**/*.module.ts` | NestJS module boilerplate (no logic) |

### New NestJS module triggers 0% coverage on new code

**Detection:** New module (service + controller + module file) has no tests

**Fix — three file types, three strategies:**

| File | Strategy | Pattern |
|------|----------|---------|
| Service | Mock external modules | `jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: mockQuery })) }))` then `new ServiceClass()` |
| Controller | Mock the service | `Test.createTestingModule({ controllers: [...], providers: [{ provide: Service, useValue: mockService }] })` |
| Module | Exclude from coverage | Add `*.module.ts` to `coveragePathIgnorePatterns` |

**Example service test** (using pg.Pool):
```typescript
const mockQuery = jest.fn();
jest.mock('pg', () => ({ Pool: jest.fn(() => ({ query: mockQuery })) }));

function makeService(): MyService { return new MyService(); }

describe('MyService (unit)', () => {
  beforeEach(() => { jest.clearAllMocks(); mockQuery.mockReset(); });

  it('calls DB with correct params', async () => {
    const svc = makeService();
    mockQuery.mockResolvedValueOnce({ rows: [{ id: 1 }] });
    const result = await svc.myMethod();
    expect(result).toEqual({ id: 1 });
    expect(mockQuery).toHaveBeenCalledWith(expect.stringContaining('SELECT'), [...]);
  });
});
```

**Example controller test** (using useValue mock):
```typescript
const mockService: jest.Mocked<Pick<MyService, 'myMethod'>> = { myMethod: jest.fn() };

beforeEach(async () => {
  const module = await Test.createTestingModule({
    controllers: [MyController],
    providers: [{ provide: MyService, useValue: mockService }],
  }).compile();
  controller = module.get(MyController);
});

it('delegates to service', async () => {
  mockService.myMethod.mockResolvedValue('result');
  expect(await controller.myEndpoint()).toBe('result');
});
```

---

## Code Smells (TypeScript)

### Prefer `.at()` over negative array indexing

**Rule:** `typescript:S7755`

**Detection:** `arr[arr.length - 1]` / `arr[arr.length - 2]` style access from the end of an array

**Fix:**
```ts
// ❌ Wrong
const last = pageCandidates[pageCandidates.length - 1]?.rank;

// ✅ Correct
const last = pageCandidates.at(-1)?.rank;
```

`.at()` is part of the `esnext` lib (web tsconfig includes it) and reads clearer when indexing from the end. Note: `arr[0]` is not flagged — only `[length - index]` patterns.

### `parseInt` should be `Number.parseInt`

**Rule:** `typescript:S6551`

**Detection:** Use of global `parseInt()` instead of `Number.parseInt()`

**Fix:**
```typescript
// ❌ Wrong
const count = parseInt(value, 10);

// ✅ Correct
const count = Number.parseInt(value, 10);
```

### Use `globalThis` instead of `window`

**Rule:** `typescript:S4143`

**Detection:** Use of `window` for browser globals

**Fix:**
```tsx
// ❌ Wrong
window.location.href = '/some-path';

// ✅ Correct
globalThis.location.href = '/some-path';
```

`globalThis` is the standard way to access the global object across all environments (browser, Node.js, workers).

### Compare with `undefined` directly instead of using `typeof`

**Rule:** `typescript:S6606`

**Detection:** `typeof globalThis.window === 'undefined'` guards

**Fix:** Prefer the direct comparison when the target is a *property access* (safe because accessing a missing property never throws, it yields `undefined`):
```ts
// ❌ Wrong — typeof guard
if (typeof globalThis.window === 'undefined') return;

// ✅ Correct — direct comparison (property access on always-present globalThis)
if (globalThis.window === undefined) return;
```

**Caveat:** keep `typeof` when the expression could throw if undeclared — e.g. a bare identifier `typeof window === 'undefined'` would throw a `ReferenceError` if evaluated directly; only bare globals need `typeof`. Also do not touch `typeof X === 'function'` type guards (different rule, different purpose).

### Class member should be `readonly`

**Rule:** `typescript:S2933`

**Detection:** A member is only assigned in the constructor and never reassigned

**Fix:**
```typescript
// ❌ Wrong
private pool: Pool;
constructor() { this.pool = new Pool({ ... }); }

// ✅ Correct
private readonly pool: Pool;
```

### Prefer `node:` prefix for built-in modules

**Rule:** `typescript:S3723`

**Detection:** Importing Node.js built-in modules without the `node:` prefix

**Fix:**
```typescript
// ❌ Wrong
import { promisify } from 'util';
import { execFile } from 'child_process';

// ✅ Correct
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
```

All Node.js built-in modules should use the `node:` prefix: `node:fs`, `node:path`, `node:child_process`, `node:util`, `node:crypto`, etc.

### `isNaN` should be `Number.isNaN`

**Detection:** Use of global `isNaN()` instead of `Number.isNaN()`

**Fix:**
```typescript
// ❌ Wrong
const safeLimit = isNaN(parsed) ? 50 : parsed;

// ✅ Correct
const safeLimit = Number.isNaN(parsed) ? 50 : parsed;
```

`isNaN()` coerces its argument; `Number.isNaN()` does not. When the value is already a `number` (e.g. the result of `parseInt`/`parseFloat`), they behave identically.

### `parseFloat` should be `Number.parseFloat`

**Detection:** Use of global `parseFloat()` instead of `Number.parseFloat()`

**Fix:**
```typescript
// ❌ Wrong
const val = parseFloat(pair.slice(eqIdx + 1).trim());

// ✅ Correct
const val = Number.parseFloat(pair.slice(eqIdx + 1).trim());
```

### Prefer `String#replaceAll()` over `String#replace()`

**Detection:** `String#replace()` called with a string argument or a global regex (`/.../g`) where every occurrence is intended to be replaced

**Fix:**
```typescript
// ❌ Wrong — global regex, all occurrences replaced
name.replace(/'/g, "''");
first.replace('foo', 'bar'); // only replaces the FIRST occurrence — hidden bug if all were intended

// ✅ Correct
name.replaceAll("'", "''");
first.replaceAll('foo', 'bar');
```

Only convert when all occurrences are intended: a `g`-flagged regex or a string argument that can appear at most once (or where replacing every occurrence is desired).

### Prefer top-level await (CommonJS constraint)

**Rule:** `Prefer top-level await over using a promise chain`

**Constraint:** `apps/api` compiles to CommonJS (`module: commonjs`), so top-level await is a **TS1378 compile error** — it cannot be used.

**Fix:** keep `bootstrap().catch(...)` for startup error handling and add a `// NOSONAR` comment with a justification on the same line as the flagged expression:

```typescript
// Top-level await is unavailable here: apps/api compiles to CommonJS (module:commonjs),
// where TLA is a TS1378 compile error. Keep bootstrap().catch() so startup failures are
// logged and the process exits non-zero. NOSONAR documents why TLA is intentionally not used.
bootstrap().catch((error) => { // NOSONAR: top-level await requires ESM (module:commonjs); .catch keeps startup errors visible
  console.error('Failed to start API:', error);
  process.exit(1);
});
```

The `// NOSONAR` comment must be on the **same line** as the flagged expression, otherwise Sonar does not recognize it.

**Revisit when migrating to ESM:** if the package is ever switched to `"type": "module"` (and the tsconfig to `module: esnext`), remove the `NOSONAR` and use top-level await instead.

### Use `RegExp.exec()` instead of `String#match()`

**Detection:** `Use the 'RegExp.exec()' method instead` — calling `.match()` with a non-global regex

**Fix:**
```typescript
// ❌ Wrong
const match = text.match(/^(\d+):(.+)$/);

// ✅ Correct — same first-match result (or null)
const match = /^(\d+):(.+)$/.exec(text);
```

### Remove duplicate characters in regex character classes

**Detection:** `Remove duplicates in this character class` — a character appears more than once inside `[...]`

**Fix:**
```typescript
// ❌ Wrong — `|` appears twice
const re = /\s(\d+:[0-9|=|]+)$/;

// ✅ Correct
const re = /\s(\d+:[0-9|=]+)$/;
```

### Remove unused imports

**Detection:** `Remove this unused import of 'X'` — an imported binding is never used

**Fix:**
```typescript
// ❌ Wrong
import Link from 'next/link';
import { Metadata } from 'next';

// ✅ Correct
import { Metadata } from 'next';
```

### Useless empty object spread

**Detection:** `The empty object is useless` — spreading `{}` (or a `|| {}` fallback feeding a spread) contributes nothing

**Fix — drop the empty object / fallback; object spread already ignores `undefined`:**
```typescript
// ❌ Wrong
const init = { method: 'POST', ...(opts.headers || {}) };

// ✅ Correct
const init = { method: 'POST', ...opts.headers };
```

### `export {}` without specifiers

**Detection:** `export statement without specifiers is not allowed` — a bare `export {};` (or `export * from './x'`) that exports nothing meaningful

**Fix — remove the empty export (a module with no exports needs no marker), or use explicit named re-exports for barrel files:**
```typescript
// ❌ Wrong — empty export placeholder
export {};

// ✅ Correct — remove it entirely (comments alone keep the file self-documenting)

// ❌ Wrong — star re-export
export * from './types';

// ✅ Correct — explicit named re-exports
export { SafeUser, LoginResponse } from './types';
```

### Don't use a zero fraction in a number

**Detection:** `Don't use a zero fraction in the number` — a numeric literal whose fractional part ends in zeros (e.g. `121.7740`, `1.0`, `.5`)

**Fix — drop the trailing/leading zeros; the value is unchanged:**
```typescript
// ❌ Wrong
const lon = 121.7740;
const half = .5;

// ✅ Correct
const lon = 121.774;
const half = 0.5;
```

### Prefer optional chain over explicit null checks

**Detection:** `Prefer using an optional chain expression instead` — explicit `x && x.y` guards or `!x || !x.y` checks where a `?.` is clearer

**Fix:**
```typescript
// ❌ Wrong
if (!geoJsonData || !geoJsonData.features.length) { ... }

// ✅ Correct — same truthiness for null/undefined/empty
if (!geoJsonData?.features?.length) { ... }
```

### No nested template literals

**Detection:** `Refactor this code to not use nested template literals` — a template literal interpolated inside another template literal

**Fix — extract the inner expression into a variable:**
```tsx
// ❌ Wrong
layer.bindTooltip(`${name}: ${rate !== undefined ? `${rate}%` : 'No data'}`, { sticky: true });

// ✅ Correct
const rateLabel = rate === undefined ? 'No data' : `${rate}%`;
layer.bindTooltip(`${name}: ${rateLabel}`, { sticky: true });
```

### Unexpected negated condition

**Detection:** `Unexpected negated condition` — a `!==`/negated guard where the positive form reads clearer

**Fix — invert so the positive branch comes first:**
```tsx
// ❌ Wrong
rate !== undefined ? `${rate}%` : 'No data'

// ✅ Correct
rate === undefined ? 'No data' : `${rate}%`
```

### Useless catch clause

**Detection:** `Add logic to this catch clause or eliminate it and rethrow the exception automatically` — `catch (err) { throw err; }` adds nothing

**Fix — drop the catch block entirely; errors still propagate (keep `try`/`finally` for cleanup):**
```typescript
// ❌ Wrong
try {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return await res.json();
} catch (err) {
  throw err;
} finally {
  setLoading(false);
}

// ✅ Correct
try {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return await res.json();
} finally {
  setLoading(false);
}
```

### Reduce Cognitive Complexity

**Detection:** `Refactor this function to reduce its Cognitive Complexity from N to the M allowed` — too many nested branches/ternaries. Each nested construct costs `1 + nesting level` (e.g. an `if` inside a `for` inside an `if` is worth 3), so deep loops/conditionals blow past the limit fast.

**Fix — extract branches into named helper components/functions:**
```tsx
// ❌ Wrong — nested ternary inside each branch pushes complexity over the limit
{loading ? <Loader /> : items.length === 0 ? <Empty /> : items.map(...)}

// ✅ Correct — a helper returns the right element via sequential ifs
function SelectorList({ loading, items, emptyLabel, onSelect }) {
  if (loading) return <Loader />;
  if (items.length === 0) return <Empty label={emptyLabel} />;
  return items.map(item => <Item key={item.name} {...item} onClick={() => onSelect(item.name)} />);
}
```

**Service/method version** — the same idea applies to backend methods with nested loops:
```typescript
// ❌ Wrong — nested loops + ifs + else-ifs inside one method (CC > 15)
private findDiscrepancies(qr, db) {
  for (const qrContest of qr) {
    if (...) continue;
    for (const qrCandidate of qrContest.candidates) {
      if (...) continue;
      if (!dbCandidate) { ... } else if (votes differ) { ... }
    }
  }
  // second loop...
}

// ✅ Correct — one private method per concern; each stays flat
private findDiscrepancies(qr, db): Discrepancy[] {
  return [
    ...this.findQrToDbDiscrepancies(qr, db),
    ...this.findDbToQrDiscrepancies(db, qr),
  ];
}
private findQrToDbDiscrepancies(qr, db): Discrepancy[] { /* one loop, one if */ }
private findQrContestDiscrepancies(qrContest, dbContest): Discrepancy[] { /* candidate loop */ }
```

Extract to the point where each method has at most one loop and a shallow `if`/`else` — never two nested loops with branches.

---

## Code Smells (React/JSX)

### Form label must be associated with a control

**Rule:** `Web:S6853`

**Detection:** `A form label must be associated with a control` — `<label>` element without `htmlFor` attribute, or `<input>` without matching `id`

**Fix — either wire `htmlFor`/`id`, or use a `<span>` when it labels a non-form-control group (e.g. a row of filter buttons):**
```tsx
// ❌ Wrong — label with no control to associate
<label>Search</label>
<input type="text" />

// ✅ Correct — wire htmlFor + matching id
<label htmlFor="search-field">Search</label>
<input id="search-field" type="text" />

// ❌ Wrong — label for a button group, no control to associate
<label>Validation Status</label>

// ✅ Correct — it is a group heading, not a form label
<span>Validation Status</span>
```

### Nested ternary operations

**Rule:** `typescript:S4069`

**Detection:** Chained `condition ? A : condition ? B : C` patterns

**Fix — use a helper function or lookup object:**
```tsx
// ❌ Wrong
{status === 'A' ? <BadgeA /> : status === 'B' ? <BadgeB /> : <BadgeC />}

// ✅ Correct — extract to helper
function getStatusBadge(status: string) {
  if (status === 'A') return <BadgeA />;
  if (status === 'B') return <BadgeB />;
  return <BadgeC />;
}
```

### Array index as React key

**Rule:** `react:S6479`

**Detection:** Using array index (`key={i}`) as the React key in `.map()` render loops

**Fix — derive a composite key from the data:**
```tsx
// ❌ Wrong
{items.map((item, i) => <tr key={i}>...</tr>)}

// ✅ Correct
{items.map((item) => <tr key={`${item.id}-${item.name}`}>...</tr>)}
```

Choose key components that together uniquely identify the element. Common patterns:
- Single unique field: `key={item.id}`
- Composite: `` key={`${item.contest_code}-${item.candidate}`} ``

**recharts gotcha:** A modified `<Cell key={index} .../>` inside `<Pie>` counts as **new code** on the branch — fixing the `fill` (e.g. swapping a hex literal for a token) re-attributes the old `key={index}` smell to the new code window and fails the quality gate. Prefer the recharts 3.x pattern below, which removes both the index key and the deprecated `Cell` component.

### Deprecated recharts `Cell` component

**Rule:** `typescript:S1874`

**Detection:** Using `<Cell>` as a child of `<Pie>` (deprecated in recharts 3.x)

**Fix — color sectors via per-data `fill`, no `Cell` at all:**
```tsx
// ❌ Wrong — Cell is deprecated AND key={index} triggers S6479
<Pie data={topCandidates} dataKey="votes" ...>
  {topCandidates.map((_, index) => (
    <Cell key={index} fill={chartPalette[index % chartPalette.length]} />
  ))}
</Pie>

// ✅ Correct — decorate each data entry with `fill`; recharts renders entry.fill
const pieData = topCandidates.map((candidate, index) => ({
  ...candidate,
  fill: chartPalette[index % chartPalette.length],
}));

<Pie data={pieData} dataKey="votes" ... />
```

### Avoid `role="link"` on non-anchor elements

**Rule:** `Web:S6827`

**Detection:** Using `role="link"` on `<tr>`, `<div>`, or other non-interactive elements

**Fix:**
```tsx
// ❌ Wrong
<tr role="link" tabIndex={0} onClick={navigate}>...</tr>

// ✅ Correct — use <a> or Next.js <Link> for navigation targets
<tr
  tabIndex={0}
  onClick={() => { globalThis.location.href = '/target'; }}
  onKeyDown={(e) => { if (e.key === 'Enter') globalThis.location.href = '/target'; }}
>
  <td>
    <Link href="/target">Clickable content</Link>
  </td>
</tr>
```

Place a real `<a href>` or `<Link>` inside the row for screen readers. Keep `onClick`/`onKeyDown` for full-row interaction but without `role="link"`.

### React Hooks called conditionally

**Detection:** A hook (e.g. `useId()`) is called inside a `??` / ternary / `if`, so the call order changes between renders

**Fix — always call the hook, assign to a variable:**
```tsx
// ❌ Wrong — useId may not run, breaking hook order
const fieldId = selectProps.id ?? useId();

// ✅ Correct — hook always runs; consumer-supplied id wins afterwards
const generatedId = useId();
const fieldId = selectProps.id ?? generatedId;
```

### Component props not marked read-only

**Detection:** `Mark the props of the component as read-only` — React component props are treated as immutable

**Fix — wrap the props type in `Readonly<...>`:**
```tsx
// ❌ Wrong
function RoleChip({ user }: { user: SafeUser }) { ... }

// ✅ Correct
function RoleChip({ user }: Readonly<{ user: SafeUser }>) { ... }
```

### Non-native interactive element with a click handler

**Detection:** `Avoid non-native interactive elements` / `must have at least one keyboard listener` — a `<div>`/`<span>` with `onClick` has no keyboard access

**Fix — use a native `<button>` (keyboard support comes for free):**
```tsx
// ❌ Wrong — div with onClick, no keyboard listener
<div onClick={onClose} />

// ✅ Correct — native button
<button type="button" aria-label="Close menu" onClick={onClose} />
```

### Boolean flag parameter deciding behavior

**Detection:** `Provide multiple methods instead of using "isDone" to determine which action to take`

**Fix — split into distinct methods instead of passing a boolean:**
```tsx
// ❌ Wrong — boolean flag parameter
function getChipClass(isDone: boolean) {
  return isDone ? 'text-title' : 'border-border bg-surface text-legend';
}

// ✅ Correct — separate methods per state
function getCapturedChipClass(): string { return 'text-title'; }
function getUncapturedChipClass(): string { return 'border-border bg-surface text-legend'; }
// call site: isDone ? getCapturedChipClass() : getUncapturedChipClass()
```

### Multiple `Array#push()` calls building one array

**Detection:** `Do not call Array#push() multiple times`

**Fix — build the array declaratively with spread of conditional items:**
```tsx
// ❌ Wrong
const items: NavItem[] = [a, b];
if (cond) items.push(c);
if (cond2) items.push(d);

// ✅ Correct
const items: NavItem[] = [
  a, b,
  ...(cond ? [c] : []),
  ...(cond2 ? [d] : []),
];
```

### Avoid `role="group"` — use semantic grouping elements

**Rule:** `Web:S1082` / `accessibility` — `Use <details>, <fieldset>, <optgroup>, or <address> instead of the "group" role to ensure accessibility across all devices`

**Detection:** A `<div role="group">` (or any element with `role="group"`) used to group related controls

**Fix — replace the generic ARIA role with the semantic HTML element that carries the grouping natively:**
```tsx
// ❌ Wrong — generic div with ARIA group role
<div role="group" aria-label="Chart display">
  <button aria-pressed={isBar}>Bar</button>
  <button aria-pressed={!isBar}>Pie</button>
</div>

// ✅ Correct — fieldset is the semantic group for related controls
<fieldset aria-label="Chart display">
  <button aria-pressed={isBar}>Bar</button>
  <button aria-pressed={!isBar}>Pie</button>
</fieldset>
```

Use `<fieldset>` for groups of form controls/buttons, `<details>` for disclosure groups, `<optgroup>` inside `<select>`, and `<address>` for contact info — each conveys the grouping to assistive tech without an explicit ARIA role.

### Useless assignment / unused variable

**Rule:** `cwe:570` / `unused` — `Remove this useless assignment to variable "X"`

**Detection:** A variable is assigned but never read (or its value is overwritten before use)

**Fix — delete the dead assignment; keep only what is consumed:**
```typescript
// ❌ Wrong — firstContest is never read
const contests = results?.contests ?? [];
const firstContest = contests.length > 0 ? contests[0] : null;
const showEmptyState = !loading && contests.length === 0;

// ✅ Correct — only keep the values that are used
const contests = results?.contests ?? [];
const showEmptyState = !loading && contests.length === 0;
```

If the variable was intended for future use, either wire it up or remove it until needed — dead code still triggers the quality gate.

---

## Quality Gate Checklist

Before pushing, verify:

1. [ ] `pnpm test` passes locally
2. [ ] Coverage is above 80% (check `All files` line %)
3. [ ] All test files use `--coverage` mode
4. [ ] Mock-based tests exist for modules using external services (pg, ioredis, duckdb)
5. [ ] Frontend is excluded from coverage if no test framework exists
6. [ ] No global `parseInt` — use `Number.parseInt` instead
7. [ ] All `<label>` elements have `htmlFor` matching an `<input>` `id`
8. [ ] No nested ternary operations in JSX — use helper functions
9. [ ] No array index as React key — derive keys from data
10. [ ] No deprecated recharts `Cell` — color `<Pie>` slices via per-data `fill` instead
11. [ ] No `role="link"` on non-anchor elements — use `<a href>` or `<Link>`
12. [ ] Use `globalThis` instead of `window` for browser globals
