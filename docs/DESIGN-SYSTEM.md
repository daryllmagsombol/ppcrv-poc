# PPCRV Design System

**Status:** Active — source of truth for all UI in `apps/web`
**Source of truth:** Figma file *PPCRV Project (Copy)*, page *PPCRV Design* (`4:59`)
**Implementation plan:** [`docs/superpowers/plans/2026-08-12-design-system-revamp-plan.md`](superpowers/plans/2026-08-12-design-system-revamp-plan.md)

---

## 1. Principles

1. **One source of truth.** Every color, font, radius, shadow, and chart color is defined once in `apps/web/src/design-tokens/`. Tailwind config, components, and charts all import from it. Never hardcode a hex value.
2. **Figma-parity.** Values below are extracted 1:1 from the Figma file. When the design changes, update tokens here first, then the Figma.
3. **Semantic over literal.** Use `bg-surface` not `bg-white`, `text-body` not `text-gray-500`. Literal utilities make refactors and theming impossible.
4. **No hardcoded colors.** Hex values in `apps/web/src/**` (outside `design-tokens/` and `globals.css`) are rejected by lint and CI.

---

## 2. Token Architecture

Three layers, matching Tailwind v3 conventions:

```
apps/web/src/design-tokens/index.ts   ← Layer 1: PRIMITIVE tokens (typed object)
        │
        ├──→ tailwind.config.ts        ← Layer 2: SEMANTIC mapping → utility classes
        ├──→ chart/analytics components ← Layer 3: component usage (imports palette)
        └──→ this document              ← documentation stays in sync
```

- **Layer 1 — Primitives**: raw values from Figma (hex, px, weights). Single typed TS object.
- **Layer 2 — Semantics**: `tailwind.config.ts` maps primitives into names with meaning (`surface`, `primary`, `body`). Produces classes like `bg-surface`, `text-title`, `border-border`, `rounded-card`, `shadow-card`.
- **Layer 3 — Components**: UI built from Layer 2 utilities + documented patterns in §5.

> **Why TS module instead of CSS variables?** This app renders charts (recharts, inline SVG) that must read values at runtime — CSS/Tailwind config can't serve `fill={...}` on a `<Cell>`. A shared TS module serves both Tailwind classes and runtime consumers from the same object. CSS variables would be added only if dark-mode/runtime theming becomes a requirement.

---

## 3. Design Tokens

All values extracted from Figma frame `76:9920` (Desktop/Main Page), cross-checked against login `76:10162` and mobile variants.

### 3.1 Color — Primitives

| Token | Value | Usage |
|---|---|---|
| `color/bg` | `#F6F7F9` | Page background |
| `color/surface` | `#FFFFFF` | Cards, header, inputs, inactive chips |
| `color/primary` | `#0284C7` | CTA buttons, active chips, table header band, page titles, active link color |
| `color/logo` | `#00A1E4` | PPCRV logo wordmark (when not using image) |
| `color/title` | `#1E293B` | Headings, nav items, section labels |
| `color/body` | `#64748B` | Muted body text, field labels, "Data last updated", table cells |
| `color/border` | `#B0B0B0` | Card borders (0.5px), select/input borders |
| `color/field-value` | `#2A2E33` | Selected dropdown value text |
| `color/legend` | `#8C97A7` | Legend candidate names, secondary labels |
| `color/zebra` | `#F7F7F7` | Alternate table rows |
| `color/divider` | `#DADADA` | Table row dividers (0.5px) |
| `color/scrim` | `#000000` 25% | Mobile overlay backdrop |

### 3.2 Color — Chart Palette

| Token | Value | Figma variable |
|---|---|---|
| `chart/info` | `#62B2FD` | System/Info/400 |
| `chart/success` | `#9BDFC4` | System/Success/300 |
| `chart/danger` | `#F99BAB` | System/Danger/300 |
| `chart/caution` | `#FFB44F` | System/Caution/500 |
| `chart/primary-300` | `#9F97F7` | Color/Primary/300 |
| `chart/mint` | `#00C8B3` | Accents/Mint |

Use in order for categorical data (donut, bars, maps). `chart/info` is the first/default segment.

### 3.3 Typography

Typeface: **Open Sans** for all app text. **Arial Black** for the PPCRV logo wordmark only. (DM Sans appears in Figma legend values — treat as a secondary numeric face for chart legends.)

| Token | Face | Weight | Size | Line-height | Usage |
|---|---|---|---|---|---|
| `type/page-title` | Open Sans | ExtraBold | 40 | 54 | Page H1 ("Election Results") — colored `primary` |
| `type/section-title` | Open Sans | Bold | 32 | 44 | Contest/section headings — colored `primary` |
| `type/card-title` | Open Sans | Bold | 24 | 33 | Card titles — colored `title` |
| `type/subtitle` | Open Sans | Regular | 18 | 25 | Descriptions ("6 out of 12 positions shown") |
| `type/nav` | Open Sans | SemiBold | 16 | 22 | Nav items, table data cells, pagination digits |
| `type/table-header` | Open Sans | Medium | 16 | 22 | Table column headers — white on `primary` |
| `type/label-bold` | Open Sans | Bold | 14 | 19 | "Volunteer" role label |
| `type/label` | Open Sans | Medium | 14 | 19 | Field labels, selected values, "(Volunteer)" |
| `type/body` | Open Sans | Regular | 14 | 19 | Body copy, field placeholders |
| `type/caption` | Open Sans | SemiBold | 12 | 16 | CTA text ("Logout", "Sign in") |
| `type/legend-title` | Open Sans | SemiBold | 10 | 12 | Legend "LEGEND" captions |
| `type/legend-name` | Open Sans | Regular | 10 | 12 | Legend candidate names |
| `type/logo` | Arial Black | Regular | 28 | 39 | PPCRV wordmark |

Letter-spacing: **0** throughout.

### 3.4 Radii

| Token | Value | Usage |
|---|---|---|
| `radius/card` | 8 | Cards, CTA buttons |
| `radius/input` | 6 | Dropdowns, inputs, pagination chips |
| `radius/table-top` | 8 (top only) | Table header band (`rounded-t-lg`) |
| `radius/swatch` | ~full | Legend swatches (8×8px) |

### 3.5 Shadows

| Token | Value | Usage |
|---|---|---|
| `shadow/header` | `0 4px 12px rgb(0 0 0 / 12%)` | Header bar |
| `shadow/card` | `0 4px 12px rgb(0 0 0 / 10%)` | Cards |

### 3.6 Spacing

Figma gaps and margins, mapped to Tailwind's spacing scale by value:

| Value | Usage |
|---|---|
| 128 | Page horizontal margin (desktop) |
| 32 | Logo ↔ nav gap |
| 24 | Nav item gap, selection-card internal, table header padding |
| 16 | Donut ↔ legend, user-chip group, card padding |
| 12 | Selection sections, legend items, CTA padding |
| 8 | Label ↔ field, pagination chip gap, swatch ↔ label |
| 4 | Logo + wordmark, CTA icon ↔ text, nav active underline |

---

## 4. State & Interaction

| Element | Default | Active/Selected | Hover |
|---|---|---|---|
| Nav tab | text `title` | 3px underline `#1E293B` | — |
| Pagination chip | bg `surface`, text `primary` | bg `primary`, text `surface` | — |
| CTA button | bg `primary`, border `primary` 2px, white text | — | 90% opacity |
| Table row | white / zebra `#F7F7F7` alternating | — | zebra bg |
| Select field | border `border`, opacity 0.8, value `field-value`, label `body` | — | — |

---

## 5. Component Patterns

### 5.1 Header / Nav

- 76px tall, white, `shadow/header`, horizontal padding 128 (desktop)
- Left: logo (`image 4`, 36×36) + "PPCRV" (`type/logo`)
- Center: nav — Results / Analytics / Validate / Compare (`type/nav`, gap 24). Validate & Compare hidden for public/anonymous users.
- Right: role chip "Volunteer (Volunteer)" (`label-bold` primary + `label` muted), then CTA (`Logout` on `#0284C7` for authenticated, or `Login` link for anonymous)
- Active tab: 3px underline in `title`

### 5.2 CTA Button

- bg `primary`, border 2px `primary`, radius 8, padding 6/12
- Text `type/caption` white + optional icon (white 1.5px strokes)

### 5.3 Select Field (cascading dropdown)

- White, radius 6, border `border` 0.5px at opacity 0.8, height 40
- Label above field in `body` `type/label`; selected value in `field-value`

### 5.4 Results Table

- Column headers: white `type/table-header` on `primary` band (radius 8 top-only, padding 24)
- Rows: alternating `surface` / `zebra`, 0.5px `divider` bottom border, 73px rows
- Pagination: chips radius 6 (pattern per §4)

### 5.5 Donut + Legend

- Semi-donut 180° (donut = 180×180px), stroke arcs in `chart/*` palette order
- Legend: swatch 6.4×6.4px (radius full), candidate name `legend-name`, value DM Sans Bold 12 `field-value` with cents DM Sans Regular 10 `legend`

### 5.6 Login Card

- 570×265px, white, radius 8, `shadow/card`, centered
- H1 "Volunteer Login" `type/page-title`, tagline `type/subtitle` ("Sign in to validate precincts and compare VCM receipts.")
- Fields: Username / Password + eye toggle (`fi-br-eye` / `fi-br-eye-crossed`)
- CTA "Sign in" full-width (`type/caption`)
- Footer: "Want to see the public results? Click here" — "Click here" link in `primary`

### 5.7 Mobile Menu Overlay

- White panel (width ~2/3) over `scrim` 25%
- Nav stack: Results / Analytics / Validate / Compare / divider / Volunteer / Logout

---

## 6. Responsive

- **Desktop**: 1440×1024 reference. Page margins 128. Two-column layout (selection sidebar + results table + donut card).
- **Mobile**: 402px reference (Figma `76:10300`, `76:10739`). Header collapses to logo + hamburger. Menu is overlay (§5.7). Filters, table, and donut stack vertically. Login card goes full-width.

---

## 7. Usage Rules (enforced)

> **Live as of Phase 1:** enforcement is wired into CI (`.github/workflows/On-push.yml` runs lint + the token check script on every push).

1. **No raw hex in components.** `#[0-9A-Fa-f]{6}` is banned in `apps/web/src/**` outside `design-tokens/` and `globals.css` (ESLint `no-restricted-syntax` + `scripts/check-design-tokens.mjs` in CI).
2. **Use semantic utilities** (`bg-surface`, `text-body`, `border-border`, `rounded-card`, `shadow-card`) over Tailwind defaults where a semantic token exists. Utility names derive from the token module keys (e.g. `border` → `border-border`, `fieldValue` → `text-fieldValue`) — verify against `design-tokens/index.ts` before use, since Tailwind silently drops unknown classes (no build error).
3. **Charts import the palette**, never redeclare colors: `import { chartPalette } from '@/design-tokens'`.
4. **Fonts** load via Open Sans; do not introduce new font families without updating tokens + this doc.
5. All tokens documented here must exist in `design-tokens/index.ts` and vice versa (a check script keeps them in sync).

---

## 8. Migration Status

| Page | Status |
|---|---|
| Foundation (tokens, tailwind, fonts, check script) | ✅ Done (Phase 0) |
| Results (`/results`) | ✅ Done (Phase 3) |
| Login (`/login`) | ✅ Done (Phase 4) |
| Shared header/nav | ✅ Done (Phase 2) |
| Analytics (`/analytics`) | ✅ Done (Phase 5) |
| Compare (`/compare`, QR scanner) | ✅ Done (Phase 6) |
| Validate (`/validate`, `/validate/[precinctId]`) | ✅ Done (Phase 7) |
| User Management (`/user-management`) | ✅ Done (Phase 8) |
| Mobile layouts | ✅ Done (Phase 9) |
| Enforcement (ESLint + CI) | ✅ Done (Phase 1) |

See the [implementation plan](superpowers/plans/2026-08-12-design-system-revamp-plan.md) for the phased rollout.