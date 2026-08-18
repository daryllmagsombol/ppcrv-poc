# Changelog: Validate Figma spacing + mobile overlay + map stacking

**Branch:** `feature/fix-ui-revisions`
**Date:** 2026-08-17

## Summary

Three small UI fixes grounded from Figma `PPCRV Design` (`WRpbY49fubCIwLDauzyuV7`), on top of the SonarQube gate batch: validate count row now shows the page suffix and breathes like the design, the analytics map no longer bleeds through the mobile hamburger, and the mobile hamburger itself now matches the `Mobile/Login/Overlay` (402px) full-width centered spec.

## Root causes

1. **Validate count missing page + cramped stack** — the count row rendered `Showing X–Y of N precincts` (en-dash, lowercase) with `mt-6/mb-3 text-sm text-body` and no divider above it, so it felt compacted vs Figma `Desktop/Validate` (`201:12884`/`201:13159`): `Showing 1 to 20 of 93,269 Precincts (Page 1 of 1873)` at Regular 18 `#1E293B`, with a page-level `Line 2` (`0.5px #B0B0B0`) and 40px/40px/24px vertical rhythm (card→line 40.5, line→text 40, text→table 24).
2. **Map over hamburger on mobile analytics** — Leaflet panes render at `z-index 400–800` while the header was `z-10` and the mobile drawer was `z-50 w-2/3 right-0` over a `bg-black/25` scrim. On mobile the map painted over the drawer.
3. **Hamburger not matching `Mobile/Login/Overlay`** — 2/3-width right drawer, left-aligned list, `PPCRV` wordmark only in a `justify-between` header with desktop `px-32`, no centered stack. Figma mobile overlay is full-bleed, centered, `402px` with `X` top-left and `PPCRV` logo retained.

## Changes

| File | Change |
|---|---|
| `apps/web/src/app/validate/page.tsx` | Count row: `text-sm text-body` → `text-lg text-title` (`18px #1E293B`, Regular), `X–Y` → `X to Y`, `precincts` → `Precincts`, added suffix `(Page P of T)`. Added page-level divider `<hr class="border-t-[0.5px] border-border" />` above the count (Figma `Line 2`). Opened stack: `mt-6` → `mt-10` (card→line), `mt-3` → `mt-10` (line→count), `mb-3` → `mb-6` (count→table). |
| `apps/web/src/app/app-header.tsx` | `MobileMenu`: `z-50 + w-2/3 right-0 + translate + scrim` → `z-[60]` full-overlay `inset-0 w-full items-center bg-surface px-6`. Top bar now `X (left h-10 w-10) — centered LogoLink compact (34×34) — spacer` (X top-left, logo retained when open per spec). Nav + auth centered `max-w-[320px] text-center`, divider centered, slide changed to opacity. |
| `apps/web/src/app/layout.tsx` | Header `z-10` → `z-40` so the page stacking base sits below the overlay. |
| `apps/web/src/app/analytics/components/map-view.tsx` | Wrapper `relative z-0` so the map stays in the base stacking context (below `z-40` header and `z-[60]` menu). |

## Verification

| Check | Result |
|---|---|
| `pnpm exec tsc --noEmit --project apps/web/tsconfig.json` | ✅ PASS |
| Figma ground truth | ✅ `get_design_context 201:12811` (empty), `201:12884` + `201:13159` (populated), `155:4314` (Login) 402px mobile + token set (`bg #F6F7F9`, `primary #0284C7`, `title #1E293B`, `body #64748B`, `border #B0B0B0`, `zebra #F7F7F7`) — gaps derived: card→Line 2 `40.5px`, Line 2→Showing `40px`, Showing→table `24px` |
| Plugin | ⚠️ `server-only / 0 sessions` at commit time — overlay spec applied from grounded tokens + requested spec; re-ground `Mobile/Login/Overlay` frame recommended to confirm `mt-10` vs `mt-12` and `max-w-[320px]` |

## Notes

- No behavior change; all edits are presentational (`className` / spacing / copy).
- The inner card divider (`border-t-[0.5px]` between Selection and Validation Status) is unchanged — only the page-level line was added.
- Map fix is z-index only; no Leaflet behavior altered.
