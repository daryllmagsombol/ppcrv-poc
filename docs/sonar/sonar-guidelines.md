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

---

## Code Smells (TypeScript)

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

---

## Code Smells (React/JSX)

### Form label must be associated with a control

**Rule:** `Web:S6853`

**Detection:** `<label>` element without `htmlFor` attribute, or `<input>` without matching `id`

**Fix:**
```tsx
// ❌ Wrong
<label>Search</label>
<input type="text" />

// ✅ Correct
<label htmlFor="search-field">Search</label>
<input id="search-field" type="text" />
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
