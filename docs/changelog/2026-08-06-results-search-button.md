# Changelog: Results Page — Search Button & Filter UX

**Branch:** `feature/precinct-search-optimization`  
**Date:** 2026-08-06  

## Summary

Replaced auto-triggered results loading with a SEARCH button on the /results page. Results now only load when the user clicks Search after selecting filters, eliminating unnecessary API calls during filter cascading. Added a Clear button to reset all filters. Changed the TYPE selector from buttons to a dropdown consistent with the other filters.

---

## Changes

### Frontend (`apps/web/`)

| File | Change |
|------|--------|
| `src/app/results/components/selection-panel.tsx` | Replaced auto-trigger `useEffect` on filter changes with mount-only national results load + `buildFilters`/`handleSearch` callbacks + SEARCH button. Added `handleClear` to reset all filters and dropdowns. Changed TYPE category from button row to `CascadingDropdown`. |
| `src/app/results/page.tsx` | No functional changes — `handleSelectionChange` remains as the callback, now invoked by SEARCH button click instead of useEffect. |

### Behavior

- **Before:** Every dropdown/category change triggered a live API call at each level of the hierarchy (region → province → municipality → barangay → voting center → contest)
- **After:** Initial load shows national results automatically. Subsequent filter changes require clicking the SEARCH button. Clear button resets all filters, dropdowns, and re-fetches national contests.
- TYPE selector is now a standard dropdown (was a horizontal row of pill buttons)
- SEARCH button: light navy (`#2A4A6C`), right-aligned, `w-auto`
- CLEAR button: outlined, placed next to SEARCH

## Verification

- `npx tsc --noEmit`: PASS
