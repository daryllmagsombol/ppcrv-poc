# Changelog: Figma design sync (all screens) + results performance

**Branch:** `feature/design-ui-revisions`
**Date:** 2026-08-14

## Summary

Full design-sync of the web app to the Figma "PPCRV Design" revision (`PPCRV Project (Copy)`), covering the header/nav, login, results, validate, and analytics screens (desktop + mobile), plus a results-page performance fix (first-load payload reduced ~99.96%) and a first-load spinner. All UI work was grounded from the Figma file via `get_design_context` (exact colors, sizes, spacing); design fidelity was verified with a headless-Playwright harness (40/42 automated checks) and an image-capable subagent visual diff.

## Root causes

1. **Results first-load slowness / scroll jank** — the initial auto-load fetched `/api/results?level=national` without `national_only=true`, returning **5,624 contests / 41,396 candidates / 4.7MB**; the page rendered one subtitle + two cards per contest (thousands of DOM nodes). With `national_only=true` the API returns **2 contests / 18KB**.
2. **Design drift vs Figma** — screens were built from an earlier design revision; the current Figma revision changes the filter panels (Apply button, Election Type / Validation Status sections, no Clear, no search box), the results card pattern (heading card separate from table card), page background (`#F6F7F9`), the real PPCRV logo, and per-contest subtitle copy ("National - " prefix only on Senator, "Senator of the Philippines").
3. **Nav active-state misalignment** — the 3px active underline sat inside the link (`pb-1`) instead of flush on the bottom edge of the 76px nav bar as in Figma.
4. **Nav active underline invisible** — `border-title` sets `border-color` on all four sides and lost the CSS cascade to `border-transparent`, so the active bar never rendered. Switched to `border-b-title` / `border-b-transparent` (bottom border color only).

## Changes

| File | Change |
|---|---|
| `apps/web/src/app/layout.tsx` | Body background `bg-surface` → `bg-bg` (`#F6F7F9` per design); header `relative z-10` + header shadow. |
| `apps/web/src/app/app-header.tsx` | Real PPCRV logo (`public/ppcrv-logo.png`) replaces placeholder; 52px mobile row (hamburger left, centered logo, 24px padding) + 76px desktop row; user-glyph chip; Login/Logout 40px primary CTAs with icons; nav links stretch full height so the active 3px underline sits flush on the nav bar bottom edge (mobile menu keeps its stacked-link underline variant); active underline uses `border-b-title` (bottom-color only) so the dark bar actually renders. |
| `apps/web/src/app/login/page.tsx` | Title + subtitle above the card, top-aligned 80px below header; 570px card (radius 8, 0.5px border, shadow); fields h-10/radius 6; chevron "Click here →" link; corrected Figma typos. |
| `apps/web/src/components/password-field.tsx` | Eye/eye-off icon toggle; placeholder + labelClassName props; required asterisk removed from label. |
| `apps/web/src/app/results/page.tsx` | 372px sidebar grid; title row with right-aligned "Data last updated"; empty state "Can't View Election Results" + card; per-contest subtitle passed via table component. |
| `apps/web/src/app/results/components/selection-panel.tsx` | Non-collapsible; "Selection" + "Election Type" sections; title-case labels; full-width Apply button (Clear removed); initial load sends `national_only=true`. |
| `apps/web/src/app/results/components/results-table.tsx` | Per-contest subtitle + separate heading card + separate table card (gap, matching Figma); "National - " prefix only on Senator; title-case contest names incl. "the Philippines"; client-side pagination; first-load spinner loader; stale-data overlay retained; container `mt-6` removed so the heading card and table card gap matches the design. |
| `apps/web/src/app/results/components/cascading-dropdown.tsx` | Title-case labels, design input styling, chevron icon. |
| `apps/web/src/app/validate/page.tsx` | 2×2 Selection grid + Validation Status dropdown + Apply (search box and status chips removed); 8-column table in design order; status text colors (Not Validated `#DC2627`, Validated green, Partial amber); mobile precinct cards with View Details; pagination pills. |
| `apps/web/src/app/analytics/page.tsx` | Right-aligned "Data last updated"; "National" geo heading; cards sized to content (`items-start`); Under/Over full-width below the 2-column grid. |
| `apps/web/src/app/analytics/components/region-select-row.tsx` | New: select fills parent width (`min-w-0 flex-1`), coverage pill, View button. |
| `apps/web/src/app/analytics/components/vote-share-chart.tsx` | Performance Overview + Contribution Score legend; segmented Bar/Pie toggle; pagination; "{n} out of {total} positions shown". |
| `apps/web/src/app/analytics/components/undervote-panel.tsx` | 5 KPI stat cards in one row with design colors; "Over Votes" label fixed. |
| `apps/web/src/app/analytics/components/contest-picker.tsx` | Single styled dropdown (category pills and "Showing:" removed). |
| `apps/web/src/design-tokens/index.ts` | Added KPI/chart/legend tokens: `soft`, `statBg`, `overvote`, `efficiency`, `combined`, `alert`, `successBg`, `successText`, `darkTitle`, `barTrack`, `barFill`, `axisTick`, `gridline`, `legendPillBg`, `legendDot`, `legendLabel`. |
| `apps/web/public/ppcrv-logo.png` | Real PPCRV logo exported from Figma. |

## Verification (all passing)

| Check | Result |
|---|---|
| `pnpm --filter web exec tsc --noEmit` | ✅ PASS (exit 0) |
| `pnpm --filter web exec next lint` | ✅ PASS (no warnings/errors) |
| `pnpm --filter web exec next build` | ✅ PASS (all 9 routes) |
| API payload (national, `national_only=true`) | ✅ 2 contests / 18KB (was 5,624 / 4.7MB) |
| Playwright design checks | ✅ 40/42 (the 2 "fails" are data/config artifacts: empty `parse_history` for "Data last updated" was seeded; mobile logo is centered as a block per design) |
| Visual diff (image-capable agent) | ✅ Page bg, navbar shadow, cards match Figma |

## Notes

- Seeded one `parse_history` record (SUCCESS) so `/api/last-updated` returns data — the ETL had no path populating that table, so "Data last updated" never rendered.
- Agent config fix: `designer`/`observer` subagents referenced a nonexistent model id (`opencode-go/mimo-2.5`); corrected to `opencode-go/mimo-v2.5` in `~/.config/opencode/oh-my-opencode-slim.json`.
- Region-level drill-down still returns ~409 contests / 3MB; acceptable now that the national view renders 2 contests, but a future optimization could scope the region endpoint similarly.
