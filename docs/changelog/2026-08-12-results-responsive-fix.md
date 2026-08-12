# Changelog: Results page responsiveness fix

**Branch:** `feature/design-ui-revisions`
**Date:** 2026-08-12

## Summary

Fixed three responsiveness/UX defects reported on `/results` after the Phase 9 mobile pass: mid-width layout crush, trapped scrolling, and loading lag on large contest lists. Styling/responsiveness only — no behavior or data changes.

## Root causes

1. **Margin crush at mid-widths** — `md:px-32` applied the 128px desktop margin (§6, defined for the 1440px reference) from 768px upward. At 768px that left only 512px of content; at 1024px the table column shrank to ~424px against the table's fixed `min-w-[600px]`, forcing horizontal scroll on every contest card.
2. **Scroll trap** — `overflow-x-auto` + fixed `min-w-[600px]` turned every table card into a horizontal scroll container. During window resize these containers captured wheel/trackpad gestures, making page scrolling feel stuck.
3. **Loading lag** — the loading state re-rendered the entire dimmed contest list under an overlay (national results = many contests × many rows) with no skip of off-screen layout/paint work.

## Changes

| File | Change |
|---|---|
| `apps/web/src/app/results/page.tsx` | Page container margins `px-4 md:px-8 lg:px-16 xl:px-32` — progressive; full 128px only at the xl/1440px reference. |
| `apps/web/src/app/results/components/results-table.tsx` | Table wrapper `overscroll-x-contain` (stops scroll capture); table `min-w-[600px] lg:min-w-0` (fills column at lg+, scrolls only when genuinely narrow); cells `px-4 py-4 sm:px-6 sm:py-6` (lighter rows on small screens); each contest block `[content-visibility:auto] [contain-intrinsic-size:auto_480px]` (off-screen tables skip layout/paint during loading re-renders). |

## Verification (all passing)

| Check | Result |
|---|---|
| `cd apps/web && pnpm lint` | ✅ PASS |
| `cd apps/web && pnpm exec tsc --noEmit` | ✅ PASS (exit 0) |
| Tailwind compile probe | ✅ `overscroll-x-contain`, `min-w-0`, `content-visibility`, `contain-intrinsic-size` all generate CSS |

## Notes

- The same `md:px-32` margin pattern exists on `/validate`, `/compare`, and `/user-management` — same latent mid-width crush. Pending user confirmation to apply the same progressive-margin fix there.
