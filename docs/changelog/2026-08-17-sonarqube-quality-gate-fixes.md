# Changelog: SonarQube quality gate fixes — analytics + results

**Branch:** `feature/fix-ui-revisions`
**Date:** 2026-08-17

## Summary

Fixed 7 SonarQube code smells across the analytics and results screens that were failing the quality gate. All issues were maintainability / adaptability / intentionality smells — no behavior changes. Updated `docs/sonar/sonar-guidelines.md` so the same patterns are avoided in future contributions.

## Root causes

1. **Boolean flag parameters (`vote-share-chart.tsx` L26, L32)** — `getSegmentClass(isActive)` and `getPageButtonClass(active)` used a single boolean to select between two unrelated style branches (`design:type-dependent` / `Adaptability/Maintainability`). Sonar flags this because callers must know the internal branching and the method has two reasons to change.
2. **Non-semantic group role (`vote-share-chart.tsx` L140)** — the Bar/Pie segmented toggle used `<div role="group">` instead of a semantic grouping element (`accessibility/react` / `Consistency/Maintainability`). Generic ARIA roles are less reliably conveyed to assistive tech than native HTML semantics.
3. **Nested template literals (`analytics/page.tsx` L38)** — `` `${count} ${count === 1 ? noun : `${noun}s`} loaded` `` nested a template literal inside an interpolation (`brain-overload/confusing` / `Intentionality/Maintainability`), hurting readability and increasing cognitive load.
4. **Negated condition (`results-table.tsx` L108)** — `positions != null ? A : B` put the negated guard first (`readability` / `Intentionality/Maintainability`), which reads less naturally than the positive form.
5. **Unused import + useless assignment (`results/page.tsx` L6, L83)** — `BreadcrumbNav` was imported but never rendered, and `firstContest` was assigned but never read (`es2015/type-dependent`, `cwe/unused` / `Intentionality/Maintainability`). Dead code still counts as new code for the gate.

## Changes

| File | Change |
|---|---|
| `apps/web/src/app/analytics/components/vote-share-chart.tsx` | Split `getSegmentClass(isActive)` → `getActiveSegmentClass()` + `getInactiveSegmentClass()` and `getPageButtonClass(active)` → `getActivePageButtonClass()` + `getInactivePageButtonClass()`; call sites now branch explicitly (`condition ? getActive*() : getInactive*()`). Replaced `<div role="group">` with `<fieldset aria-label="Chart display">` for the Bar/Pie toggle. |
| `apps/web/src/app/analytics/page.tsx` | Extracted nested template literal into `const pluralNoun = noun + 's'` so the return is `` `${count} ${count === 1 ? noun : pluralNoun} loaded` ``. |
| `apps/web/src/app/results/components/results-table.tsx` | Inverted negated condition: `positions != null ? Math.min(...) : length` → `positions == null ? length : Math.min(...)`. |
| `apps/web/src/app/results/page.tsx` | Removed unused `BreadcrumbNav` import and dead `firstContest` assignment. |
| `docs/sonar/sonar-guidelines.md` | Added sections: *Avoid `role="group"` — use semantic grouping elements* (`<fieldset>` / `<details>` / `<optgroup>` / `<address>`) and *Useless assignment / unused variable* with detection + fix patterns. |

## Verification

| Check | Result |
|---|---|
| `pnpm exec tsc --noEmit --project apps/web/tsconfig.json` | ✅ PASS (exit 0, no diagnostics) |
| SonarQube issues (7) | ✅ All addressed — no remaining `type-dependent` flag-param, `react` group-role, `brain-overload` nested-template, `readability` negated-condition, `unused` import/assignment smells |
| `docs/sonar/sonar-guidelines.md` | ✅ Updated with new rules + before/after examples |

## Notes

- Behavioral output is unchanged — all fixes are structural (function splits, condition inversion, semantic element swap, variable extraction, dead-code removal).
- The `fieldset` retains `aria-label="Chart display"` so the toggle group remains labeled for assistive tech without needing `role="group"`.
