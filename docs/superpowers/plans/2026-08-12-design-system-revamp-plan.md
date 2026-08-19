# Design System Revamp — Implementation Plan

**Date:** 2026-08-12
**Status:** Approved (plan only — no code changes in this commit)
**Figma source:** *PPCRV Project (Copy)* page *PPCRV Design* (`4:59`)
**Reference doc:** [`docs/DESIGN-SYSTEM.md`](../../DESIGN-SYSTEM.md)

---

## 1. Goal

Align the existing `apps/web` UI with the Figma design (file *PPCRV Project (Copy)*, page *PPCRV Design*), by:

1. Creating a **design system** with a single source of truth for tokens.
2. Writing **`docs/DESIGN-SYSTEM.md`** (done — this plan's companion).
3. Making the design **consistent across all code** — tokens everywhere, no hardcoded hex, enforced by lint + CI.
4. Full **responsive** implementation (desktop + mobile per Figma).

This plan covers **all pages** (results, login, analytics, compare, validate, user-management) plus the shared header/nav.

---

## 2. Current State (before)

| Aspect | Current |
|---|---|
| Design language | "Ballot paper" — `#1B3A5C` ink, `#F8F6F0` cream bg, `#C41E3A` stamp red |
| Fonts | Playfair Display (display), Source Sans 3 (body), JetBrains Mono |
| Tokens | 6 custom colors in `tailwind.config.ts`, but **130+ hardcoded hex** across components (84× `#1B3A5C`) |
| Charts | recharts + inline SVG with hardcoded `COLORS` arrays (e.g. `vote-share-chart.tsx`) |
| Responsive | Desktop-focused (`max-w-5xl`/`max-w-7xl`), no mobile nav |
| Shared UI | None — each page inlines its own styles |

---

## 3. Target Design System

### 3.1 Token module (single source of truth)

New file: `apps/web/src/design-tokens/index.ts`

```ts
// Primitive tokens — extracted 1:1 from Figma
export const colors = {
  bg: '#F6F7F9',
  surface: '#FFFFFF',
  primary: '#0284C7',
  logo: '#00A1E4',
  title: '#1E293B',
  body: '#64748B',
  border: '#B0B0B0',
  fieldValue: '#2A2E33',
  legend: '#8C97A7',
  zebra: '#F7F7F7',
  divider: '#DADADA',
  scrim: 'rgb(0 0 0 / 25%)',
} as const;

export const chartPalette = ['#62B2FD', '#9BDFC4', '#F99BAB', '#FFB44F', '#9F97F7', '#00C8B3'] as const;

export const radii = { card: 8, input: 6, swatch: 'full' } as const;
export const shadows = {
  header: '0 4px 12px rgb(0 0 0 / 12%)',
  card: '0 4px 12px rgb(0 0 0 / 10%)',
} as const;
// typography, spacing, breakpoints similarly
```

### 3.2 Tailwind semantic mapping

Extend `apps/web/tailwind.config.ts`:

```ts
import { colors, chartPalette, radii, shadows } from './src/design-tokens';
// → colors.surface → bg-surface, text-title, border-default, etc.
// → chart palette as chart-0..chart-5
// → radius.card → rounded-card, shadow.card → shadow-card
```

Font families: `body` → Open Sans (all app text), `display` → Arial Black (logo wordmark only). Loaded via `next/font`.

### 3.3 Enforcement

1. **ESLint** — `no-restricted-syntax` rule banning `#[0-9A-Fa-f]{6}` literals in `apps/web/src/**`, excluding `design-tokens/` and `globals.css`.
2. **CI check** — script `scripts/check-token-usage` (grep-based) failing on hex in `src/`; wired into lint task or dedicated CI job.
3. **Doc/token sync** — a check that every token in `docs/DESIGN-SYSTEM.md` exists in `index.ts` (small node script, runnable in CI).

---

## 4. Phased Rollout

Each phase ends green: `pnpm lint`, `pnpm test` (existing suites), `pnpm build`.

### Phase 0 — Foundation
- [ ] Create `apps/web/src/design-tokens/index.ts` (all primitives from §3.1)
- [ ] Update `tailwind.config.ts` to import from it; map semantic utilities
- [ ] Add Open Sans + Arial Black via `next/font`; update `globals.css`
- [ ] Update `layout.tsx` body classes (`bg-surface text-title font-body`)
- [ ] Write a token-consistency check script
- **Verify:** build passes; a sample component renders with new `bg-surface` etc.

### Phase 1 — Enforcement tooling
- [ ] Add ESLint hex-ban rule (verify it doesn't fire on `design-tokens/` or CSS)
- [ ] Wire token-usage + token-sync checks into CI
- [ ] Sweep-and-replace: refactor existing hardcoded hex → tokens across `apps/web/src` (84× `#1B3A5C`, 23× `#F8F6F0`, chart `COLORS` arrays, etc.)
- **Verify:** `pnpm lint` passes with the ban active; grep for hex in `src/` returns only token file.

### Phase 2 — Shared header & nav
- [ ] Rebuild header per Figma §5.1: logo image + wordmark, nav (Results/Analytics/Validate/Compare), role chip, Login/Logout CTA
- [ ] Active-tab underline state
- [ ] Responsive collapse → hamburger + mobile menu overlay (§5.7)
- [ ] Extract to a shared component used by `layout.tsx` (replaces `nav-auth.tsx`)
- **Verify:** authenticated vs anonymous nav variants render correctly; mobile menu works.

### Phase 3 — Results page
- [ ] Page title `type/page-title` + "Data last updated" (`type/table-header` muted)
- [ ] Selection panel (§5.3 select fields, §5.5 donut + legend) — two-column layout
- [ ] Results table (§5.4 zebra + blue header band + pagination)
- [ ] "No Results Public" empty state (`76:10094`)
- [ ] Mobile stacked layout (`76:10300`, `76:10576`, `76:10739`)
- **Verify:** visual match against Figma frames `76:9920` + mobile variants.

### Phase 4 — Login page
- [ ] Login card (§5.6): `type/page-title`, tagline, fields + eye toggle, full-width CTA
- [ ] "No fill" / "Filled" / "Filled View Password" states (`76:10162`, `76:10208`, `76:10254`)
- [ ] Mobile login + menu overlay (`76:10400`, `76:10552`)
- **Verify:** desktop + mobile match Figma.

### Phase 5 — Analytics page
- [ ] Replace hardcoded chart `COLORS` with `chartPalette`
- [ ] Restyle vote-share-chart, map-view, undervote-panel, contest-picker, geo-selector with tokens
- **Verify:** charts match Figma palette; page shares header/typography.

### Phase 6 — Compare page
- [ ] Restyle comparison-view, category-progress, QR scanner UI with tokens
- **Verify:** scanner overlay colors/radius per design system.

### Phase 7 — Validate pages
- [ ] Restyle `/validate` and `/validate/[precinctId]`
- **Verify:** token-only, consistent spacing.

### Phase 8 — User Management page
- [ ] Restyle `/user-management`
- **Verify:** token-only, consistent with table patterns.

### Phase 9 — Mobile pass (all pages)
- [ ] 402px reference: stacked layouts, hamburger nav, touch targets
- **Verify:** mobile frames match Figma for main + login; other pages fluid.

### Phase 10 — Final verification & cleanup
- [ ] `pnpm lint` + `pnpm test` + `pnpm build` all green
- [ ] No hex in `apps/web/src` outside tokens/CSS (grep check)
- [ ] Screenshot compare desktop/mobile vs Figma (`get_screenshot` per frame)
- [ ] Update `docs/DESIGN-SYSTEM.md` migration table (§8) to Done
- [ ] Update `docs/changelog/` with dated entry per repo convention

---

## 5. Risks & Notes

- **`#1B3A5C` ambiguity**: 84 uses include borders, hover states, and chart fills — each maps to a *semantic* token (`title`, `primary`, `chart-n`), not a blind find-replace. Phase 1 sweep needs per-occurrence judgment.
- **Charts (recharts)**: colors must come from the shared module, not CSS — hence TS-module over CSS-variables (§2 of DESIGN-SYSTEM.md).
- **Validate & Compare QR scanner**: camera/scan UI is functional code; only styling changes, no behavior change.
- **Tests**: styling changes shouldn't break existing suites; run full `turbo test` after each phase. If any snapshot/visual test exists, update deliberately.
- **Sonar**: per `AGENTS.md`, keep coverage >80% in `apps/api`/`packages`; `apps/web` is excluded from coverage. No new dependencies planned (Open Sans via `next/font/google`, no extra packages).
- **Tailwind v4**: if the repo upgrades to Tailwind v4 later, tokens migrate to CSS-first `@theme` — this design (single TS source) maps cleanly.

---

## 6. Out of Scope (this plan)

- Backend/API changes
- Figma file edits (Figma is the reference; code follows it)
- Dark mode / runtime theming (add CSS variables only if it becomes a requirement)
- Icon library swap (keep vuesax/flaticon-style icons, restyled)
