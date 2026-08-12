# Changelog: Design System Revamp — Phases 3–9

**Branch:** `feature/design-ui-revisions`
**Date:** 2026-08-12

## Summary

Completed the per-page redesign rollout of the PPCRV design-system revamp. All six page areas (Results, Login, Analytics, Compare, Validate, User Management) migrated from the legacy "ballot paper" theme to the semantic tokens defined in Phases 0–2, plus a mobile responsiveness pass. Styling-only across the board — no behavior, data-fetching, or handler changes.

> **Cross-lane bug caught in review:** the DESIGN-SYSTEM.md §7 examples documented two non-existent utilities — `border-default` and `text-field-value`. Tailwind **silently drops** unknown classes (no build/lint error), so borders/values rendered unstyled. The real utilities are `border-border` and `text-fieldValue` (token keys map 1:1 to class names). Fixed repo-wide (41 occurrences across 12 files) and corrected the doc.

---

## Phase 3 — Results (`/results`)

- **`page.tsx`** — container `max-w-[1440px] px-4 md:px-32`; title `text-4xl font-extrabold text-primary` (type/page-title); "Data last updated" `text-base text-body`; two-column grid `lg:grid-cols-[320px_minmax(0,1fr)]`, stacked on mobile.
- **`selection-panel.tsx`** — card `rounded-card border-border bg-surface shadow-card overflow-hidden`; Search = §5.2 filled CTA, Clear = outline secondary variant (`border-2 border-primary`, `text-xs font-semibold`, hover:opacity-90).
- **`cascading-dropdown.tsx`** — §5.3 stacked layout: label above (`text-sm font-medium text-body`), `h-10 rounded-input border-border/80 bg-surface px-3 text-sm text-fieldValue`; added `useId()` + `htmlFor`/`id` pair (AGENTS.md label rule).
- **`results-table.tsx`** — §5.4: header band `bg-primary` white `text-base font-medium`, rows `border-b-[0.5px] border-divider even:bg-zebra`, contest title `text-3xl font-bold text-primary`; empty/loading states tokenized.
- **`breadcrumb-nav.tsx`** — `text-body`/active `text-title`; replaced `key={i}` with data-derived keys.
- **Decision:** no donut (§5.5) or pagination (§5.4) added — the current Results page has neither, and this phase is layout/table alignment only (confirmed with orchestrator).

## Phase 4 — Login (`/login`)

- Card `bg-surface rounded-card shadow-card max-w-[570px] mx-auto w-full` (full-width mobile).
- H1 `text-4xl font-extrabold text-primary`; tagline `text-lg text-body`.
- §5.3 fields: label `text-sm font-medium text-body`, input `h-10 rounded-input border-border/80 bg-surface text-fieldValue` + primary focus ring.
- CTA "Sign in" full-width §5.2 (`rounded-card border-2 border-primary bg-primary text-surface text-xs font-semibold hover:opacity-90`, `disabled:opacity-60`).
- Footer per §5.6: "Want to see the public results? **Click here**" — link `text-primary` → `/results`.
- Error banner: legacy `stamp` → `bg-chart-2/10 text-chart-2` (only danger token available).
- `window` → `globalThis` (AGENTS.md). `PasswordField` shared component untouched.
- **Caught the broken-utility bug** (`border-default`/`text-field-value` generate no CSS — empirically verified by compiling Tailwind standalone); used the compiling `border-border`/`text-fieldValue`.

## Phase 5 — Analytics (`/analytics`)

- **`page.tsx`** — title `text-4xl font-extrabold text-primary`; cards `rounded-card bg-surface p-4 shadow-card`; section titles `text-2xl font-bold text-title`; breadcrumb `text-body`/`hover:text-primary`; error alert `rounded-card` (kept `bg-red-50 text-red-700` — no token).
- **`vote-share-chart.tsx`** — kept `chartPalette` + the Phase-2 Sonar fix (no recharts `Cell`, no `key={index}`); toggle active `bg-primary text-white`, inactive `bg-zebra text-body`.
- **`map-view.tsx`** — leaflet `rgb()` colors kept (sanctioned); rows `border-b border-divider hover:bg-zebra`; wrapper `rounded-card`.
- **`undervote-panel.tsx`** — StatCard `rounded-card bg-zebra`; "Total Votes Cast" `text-ink` → `text-title`; state colors (amber/red/green/purple) kept (no tokens).
- **`contest-picker.tsx`** — §5.3 select `h-10 rounded-input border-border/80 bg-surface text-fieldValue focus:border-primary`; pills: active `bg-primary text-white`, inactive `bg-surface text-primary border-border/80`.
- **`geo-selector.tsx`** — items `rounded-card border-border/80`, hover `hover:border-primary hover:bg-primary/5 active:bg-primary/10`.
- Gray mapping convention: `gray-500/600`→`text-body`, `gray-400`→`text-legend`, `gray-700/800`→`text-title`.

## Phase 6 — Compare (`/compare` + QR scanner)

- **`page.tsx`** — title/description per §3.3; all CTAs (Start Scanning, Compare Results, Try Again) → §5.2; spinner `border-border border-t-primary`; alert/upload cards `rounded-card` (status red/green/amber kept).
- **`comparison-view.tsx`** — cards `bg-surface rounded-card border-border shadow-card`; `font-display` removed everywhere; tables `border-divider even:bg-zebra`; removed `key={index}` → `${contest_code}-${candidate}`; dashed empty-states `border-dashed border-border text-legend`.
- **`category-progress.tsx`** — captured chips use `chartPalette[1]` (success) via runtime import; nested ternary extracted to `getProgressLabel()`.
- **`qr-scanner/index.tsx`** — viewfinder `border-title rounded-card`; spinner tokenized; Confirm button → §5.2 (was green-700 — single CTA style per design system); Back/Re-scan outline buttons `border-border text-title hover:bg-zebra rounded-card`.
- **`qr-scanner/qr-overlay.tsx`** — `window.devicePixelRatio` → `globalThis.devicePixelRatio` (AGENTS.md); canvas `rgb()` colors kept (sanctioned).
- Pure-logic files (`state-machine.ts`, `use-camera.ts`, `use-qr-decoder.ts`, `geometry.ts`, `decoders/*`) untouched.

## Phase 7 — Validate (`/validate`, `/validate/[precinctId]`)

- Titles `text-4xl font-extrabold text-primary`; filter panel + cards `bg-surface rounded-card shadow-card border-border`.
- §5.3 search + 4 selects: `h-10 rounded-input border-border/80 bg-surface text-fieldValue`, labels `text-sm font-medium text-body`; added `id`/`htmlFor` pairs.
- §5.2 CTAs (Go to Compare, pagination) `rounded-card border-2 border-primary bg-primary text-surface text-xs font-semibold hover:opacity-90`.
- Filter chips: active `bg-primary text-surface border-primary`, inactive `bg-surface text-primary border-border hover:bg-zebra` (radius `rounded-input`).
- Table: zebra rows, precinct link `text-primary hover:underline`; `gray-400` → `text-legend`.
- Status colors (green/amber/red) unchanged — "status display unchanged" mandated; no tokens exist.

## Phase 8 — User Management (`/user-management`)

- Title/section titles per §3.3 (`text-4xl font-extrabold text-primary`, `text-2xl font-bold text-primary`); cards `rounded-card border-border bg-surface shadow-card`.
- §5.4 table: thead `bg-primary` white `text-base font-medium` band `rounded-t-lg` (via `overflow-hidden`), rows `border-b-[0.5px] border-divider even:bg-zebra`; inactive rows `bg-zebra text-legend`; pagination chips radius 6 (active `bg-primary text-surface`, inactive `bg-surface text-primary`).
- §5.2 CTAs (Create User, Reset Password) `rounded-card border-2 border-primary bg-primary text-surface text-xs font-semibold hover:opacity-90`.
- §5.3 inputs `h-10 rounded-input border-border/80 bg-surface text-fieldValue`; `useId`+`htmlFor` pairs added.
- Modal: `bg-scrim` backdrop (semantic token, replaces `bg-black/40`).
- Error/success mapping (no semantic tokens for these hues): errors → `bg-chart-2/10 text-chart-2` (danger), success/active → `bg-chart-1/10 text-chart-1`; admin badge `bg-primary/10 text-primary`; volunteer/inactive `bg-zebra text-body`; required asterisk `text-chart-2`.
- `window.confirm`/`window.alert` → `globalThis`.

## Phase 9 — Mobile pass (all pages)

Audited every page/component at the 402px reference; styling/responsiveness only, no behavior changes.

- **Tables scroll horizontally**: results (5-col), validate (9-col `min-w-[960px]`), user-management (`min-w-[1000px]`), precinct-detail discrepancy (`min-w-[560px]`), comparison (`min-w-[480px]`) wrapped in `overflow-x-auto` with `min-w-*` on the table — the results table was previously clipped by `overflow-hidden`.
- **Stacking**: validate filter grid `grid-cols-2` → `grid-cols-1 sm:grid-cols-2`; results/analytics/compare grids already collapsed correctly.
- **Touch targets ≥ 40px** (`min-h-[40px]`): Search/Clear, validate status chips + pagination, user-management action/pagination/modal buttons, login "Sign in", contest pills, Bar/Pie toggles, map fallback rows, Try Again, Create User; standalone text links → `inline-flex min-h-[40px] items-center`.
- **Page margins**: added `md:px-32` to analytics/compare/validate/precinct-detail/user-management (desktop 128px per §6; mobile `px-4`).
- **Card padding**: `p-6`/`p-8` tightened to `p-4` (restored via `sm:`/`md:`) on empty/loading states, error/upload cards, Add User card.
- **Overflow wraps**: analytics breadcrumb, precinct-detail scan-card header, category-progress chips, comparison header card — `flex-wrap`.
- **Modal**: reset-password modal `overflow-y-auto` + `m-auto` child (scrollable when content exceeds viewport), full-width at 402px with tightened padding.
- **Deliberately not fixed** (out of scope): `page.tsx` (home — orphan legacy landing page, not part of the token design system) and `components/password-field.tsx` (shared component outside `app/**`).

---

## Verification (all passing)

| Check | Result |
|---|---|
| `cd apps/web && pnpm lint` | ✅ PASS |
| `cd apps/web && pnpm exec tsc --noEmit` | ✅ PASS (exit 0) |
| `node scripts/check-design-tokens.mjs` | ✅ PASS (all 3 checks, exit 0) |
| `pnpm --filter @pprcv/web build` | ✅ PASS |
| Tailwind compile probe (`border-border`, `text-fieldValue`) | ✅ CSS generated; `border-default`/`text-field-value` → 0 (fixed) |
| `grep -r "#[0-9a-fA-F]\{6\}" apps/web/src` | ✅ zero matches outside `design-tokens/` |

---

## Notes & Judgment Calls

- **Status/state colors** (red/amber/green/purple) intentionally kept as Tailwind built-ins or chart-palette tints — the design system defines no semantic tokens for them; Tailwind class names don't trip the hex ban.
- **`text-white` → `text-surface`** on primary-filled CTAs for consistency with the token layer (surface = `#FFFFFF`).
- **Utility-name correctness**: Tailwind silently ignores unknown classes. Token-key spellings (`border-border`, `text-fieldValue`) are the source of truth — the doc now warns to verify against `design-tokens/index.ts`.
- **Lane execution note:** page lanes (P3–P8) ran as parallel background fixer lanes; P8 required a restart after silent infrastructure stalls. All lanes were reconciled on the clean committed baseline.
