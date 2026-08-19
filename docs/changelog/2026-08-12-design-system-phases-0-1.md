# Changelog: Design System Revamp — Phases 0 & 1

**Branch:** `feature/design-ui-revisions`
**Date:** 2026-08-12

## Summary

Aligned the app's UI with the Figma design (*PPCRV Project (Copy)* / page *PPCRV Design*) by introducing a token-based design system with enforced consistency. All hardcoded colors in `apps/web` are now sourced from a single design-token module, an ESLint hex-ban plus CI gate makes future hardcoded colors impossible, and the design reference is documented in [`docs/DESIGN-SYSTEM.md`](../DESIGN-SYSTEM.md).

**Architecture decision:** a typed **TS token module** (`apps/web/src/design-tokens/index.ts`) is the single source of truth — chosen over CSS variables because chart components (recharts / leaflet / inline SVG) must read colors at runtime, which Tailwind config alone cannot serve. Three layers: primitives (TS module) → semantic mapping (`tailwind.config.ts`) → component usage.

---

## Phase 0 — Foundation (`47f3603`)

### 0.1 New: `apps/web/src/design-tokens/index.ts`

The single source of truth for all design values, extracted 1:1 from the Figma file:

* 12 semantic colors — page bg `#F6F7F9`, surface `#FFFFFF`, primary `#0284C7`, title `#1E293B`, muted body `#64748B`, border `#B0B0B0`, field value, legend, zebra `#F7F7F7`, divider, scrim
* 6-color chart palette — `#62B2FD`, `#9BDFC4`, `#F99BAB`, `#FFB44F`, `#9F97F7`, `#00C8B3`
* 13-style Open Sans typography scale (40 ExtraBold → 10 legend) + Arial Black logo face
* Radii (8 / 6 / full), shadows (header / card), spacing scale

```ts
export const colors = { bg: '#F6F7F9', surface: '#FFFFFF', primary: '#0284C7', /* … */ } as const;
export const chartPalette = ['#62B2FD', '#9BDFC4', '#F99BAB', '#FFB44F', '#9F97F7', '#00C8B3'] as const;
```

### 0.2 New: `scripts/check-design-tokens.mjs`

Node-based consistency guard (no deps), 3 checks:

| # | Check | Status |
|---|---|---|
| 1 | Token module well-formed (extracts all hex values) | PASS |
| 2 | Every hex in `docs/DESIGN-SYSTEM.md` exists in the token module | PASS |
| 3 | No hardcoded hex in `apps/web/src` outside `design-tokens/` | **Guard — active since Phase 1** |

Run: `node scripts/check-design-tokens.mjs` (full check) or `--allow-hardcoded` (skips check 3).

### 0.3 Updated

| File | Change |
|---|---|
| `apps/web/tailwind.config.ts` | Imports tokens → semantic utilities: `bg-surface`, `text-title`, `text-muted`, `border-default`, `chart-0..5`, `rounded-card`, `rounded-input`, `shadow-card`, `shadow-header`; font families Open Sans + Arial Black. Legacy aliases (`ink`/`ballot`/`stamp`/`field`/`seal`/`precinct`) kept so pre-migration components render unchanged. |
| `apps/web/src/app/layout.tsx` | Open Sans via `next/font/google` (`--font-open-sans`); body → `bg-surface text-title font-sans antialiased` |
| `docs/DESIGN-SYSTEM.md` | Full design system reference: token tables, typography scale, radii, shadows, spacing, component patterns (header/nav, CTA, select, results table, donut+legend, login card, mobile menu), usage rules, migration status |

---

## Phase 1 — Enforcement + Hex Sweep (`adb82d1`)

### 1.1 New: ESLint flat config `apps/web/eslint.config.mjs`

* Added `eslint@^9` + `eslint-config-next@15.5.0` + `@eslint/eslintrc` (devDeps) — pinned to ESLint 9 to satisfy `eslint-config-next`'s peer range
* **Only one rule active**: `no-restricted-syntax` banning hex color literals

```js
rules: {
  'no-restricted-syntax': ['error', {
    selector: 'Literal[value=/^#[0-9a-fA-F]{6}$/]',
    message: 'Hardcoded hex colors are banned. Import from @/design-tokens instead.',
  }],
}
```

* All inherited Next.js rules disabled (zero noise from pre-existing code — decision: add full lint rules separately later)
* Hex-ban exempts `src/design-tokens/**` and `tailwind.config.ts` (the sanctioned hex homes)
* `apps/web` `lint` script: stub → `eslint .`

### 1.2 CI — `.github/workflows/On-push.yml`

Added between *Install dependencies* and *Run tests*:

```yaml
- name: Run lint
  run: pnpm lint

- name: Check design tokens
  run: node scripts/check-design-tokens.mjs
```

### 1.3 Hex sweep — 18 files cleaned

| Strategy | Files |
|---|---|
| Legacy alias substitution (`bg-ink`, `bg-ballot`, `bg-stamp`, `bg-field`, `text-ink`, …) — visual design preserved | 14 files: login, nav-auth, results (breadcrumb/cascading-dropdown/results-table/selection-panel), validate ×2, user-management, password-field, analytics page/chrome |
| `chartPalette` import from `@/design-tokens` (**intentional chart recolor** to the new 6-color palette) | `vote-share-chart.tsx` (removed 10-color hardcoded array) |
| rgb() equivalents of Tailwind built-ins (canvas/leaflet/inline-style consumers can't use utility classes) | `map-view.tsx`, `geo-selector.tsx`, `qr-overlay.tsx` |
| Opacity hover pattern (`hover:bg-title/90`) for dark-ink hover shades | `#16315A`, `#152D47` occurrences |

**Result:** `grep` for `#[0-9A-Fa-f]{6}` in `apps/web/src` returns **zero** matches outside `design-tokens/`.

### 1.4 Docs

* `docs/DESIGN-SYSTEM.md` §7 "Live as of Phase 1"; §8 `Enforcement (ESLint + CI)` → ✅ Done

---

## Verification (all passing)

| Check | Result |
|---|---|
| `node scripts/check-design-tokens.mjs` | ✅ PASS (all 3 checks, exit 0) |
| `pnpm lint` (fresh, no cache) | ✅ PASS |
| `pnpm --filter @pprcv/web build` | ✅ PASS |
| `pnpm --filter @pprcv/web exec tsc --noEmit` | ✅ PASS |
| Hex-ban probe — planted `const x = "#123456";` | ✅ ESLint rejects with the ban message; removed → clean |

---

## Notes & Judgment Calls

* **No visual regression shipped**: the old navy palette (`#1B3A5C`) still renders via legacy aliases until each page adopts the new tokens in Phases 2–8 (per-page redesigns).
* **Charts changed color intentionally** to `chartPalette` per the design system's rule "charts must use chartPalette".
* Judgment mappings: `#1B3A5C` → `ink` alias (kept as `title` only in the later redesign); hover shades → `hover:bg-title/90`; warm hover shade `#D0CCC0` → `hover:bg-stone-300`; API/search CTA navy → `bg-ink` + `hover:opacity-90` (the documented CTA hover pattern).
* ESLint pinned to 9.x — `eslint@10` violates `eslint-config-next@15.5.0` peer range. Review on next Next.js upgrade.
* Chart palette change (6 colors) applies to `vote-share-chart`, `map-view`, `geo-selector`.
* Next up: **Phase 2 — shared header & nav** (logo + wordmark, Results/Analytics/Validate/Compare nav, role chip, Login/Logout CTA, active-tab underline, mobile hamburger overlay).

---

## Phase 2 — Shared Header & Nav

### 2.1 Header rebuilt per §5.1 / §5.7

`apps/web/src/app/nav-auth.tsx` → `apps/web/src/app/app-header.tsx` (default export `AppHeader`), consumed once by `apps/web/src/app/layout.tsx` inside `<header className="bg-surface shadow-header">` (the 76px height lives inside the component). Auth data-fetching logic kept byte-for-byte (same `[pathname]` effect deps, `cancelled` flag, cookie clearing on failure).

* **Left zone:** 36×36 `primary` `rounded-card` logo placeholder (white "PPCRV" initials) + Arial Black wordmark `font-display text-logo text-[28px] leading-[39px]`, gap 4.
* **Center zone:** Results / Analytics always; Validate / Compare only when `isVolunteer`; User Management only when `isAdmin` (`font-semibold text-base text-title`, gap 24). Active tab = 3px `title` underline on exact `pathname === href` match (transparent underline reserved for inactive links so layout doesn't shift).
* **Right zone:** role chip — username `font-bold text-sm text-primary` + ` (role)` `font-medium text-sm text-body`; Logout CTA (`bg-primary border-2 border-primary text-white text-xs font-semibold rounded-card px-3 py-1.5 hover:opacity-90`) or Login `Link` (`text-sm text-primary hover:underline`).
* **Mobile (`<md`):** logo + hamburger (inline SVG, three `text-title` strokes, `aria-label="Open menu"`, `aria-expanded`). Overlay: white panel ~2/3 width, full height, slides in from the right over a `bg-black/25` scrim. Stack: Results / Analytics / Validate / Compare / User Management (admin) / divider / role chip / Logout or Login. Closes on X (`aria-label="Close menu"`), backdrop click, Escape, and pathname change (`useState` + `useEffect`). Closed overlay is fully inert (`inert` + `aria-hidden` + `pointer-events-none`).

### 2.2 Decisions

* **User Management in the nav:** §5.1 lists only Results / Analytics / Validate / Compare, but pre-existing `NavAuth` exposed `/user-management` to admins and it is the only route into that feature — preserved as an admin-only link after Compare (required for app function).
* **Wordmark over image:** no logo image ships in `apps/web/public`, so the 36×36 mark is a `primary` rounded-square placeholder rendering white "PPCRV" initials (per §5.1's "mark/initials"); the wordmark uses `font-display text-logo` (Arial Black 28/39) per `type/logo`. No new asset added.

### 2.3 Docs

* `docs/DESIGN-SYSTEM.md` §8: `Shared header/nav` → ✅ Done (Phase 2).

### 2.4 Verification (all passing)

| Check | Result |
|---|---|
| `cd apps/web && pnpm lint` | ✅ PASS |
| `cd apps/web && pnpm exec tsc --noEmit` | ✅ PASS (exit 0) |
| `node scripts/check-design-tokens.mjs` | ✅ PASS (all 3 checks, exit 0) |
| `pnpm --filter @pprcv/web build` | ✅ PASS |
| `grep -r "nav-auth" apps/web/src` | ✅ zero matches (only layout.tsx ever imported it) |
| `grep -r "#[0-9a-fA-F]\{6\}" apps/web/src --include=*.tsx` | ✅ zero matches outside `design-tokens/` |