# Final Review Fix Report — Physical Scanner Input

Branch: `feature/physical-scanner`
Verification: `cd apps/web && pnpm lint && pnpm build` — lint exit 0 (eslint . clean), build exit 0 (Next.js 15.5.20, compiled successfully, 18/18 static pages generated, type check passed).

## Fix 1 (Important) — wedge Enter default action

**File:** `apps/web/src/app/(main)/compare/components/qr-scanner/use-keyboard-wedge.ts` (`handleKeyDown`)

**Change:** Added `if (event.key === 'Enter') event.preventDefault();` immediately after the `isEditableTarget` guard and before `feedWedgeKeystroke`. Scoped to Enter only — printable chars have no default action on non-editable targets. Guard order preserved: the modifier check (Ctrl/Meta/Alt) returns first, so preventDefault only fires for unmodified Enter.

**Effect:** The scan's terminating Enter no longer propagates its default action to a focused button (torch toggle, "Compare Results", "Show Scanned Data", "Start Over"), so a scan can't activate focused UI mid-session (e.g. prematurely trigger comparison).

## Fix 2 (Minor) — key auto-repeat guard

**File:** same (`handleKeyDown`)

**Change:** Added `if (event.repeat) return;` at the top of `handleKeyDown`, after the modifier check.

**Effect:** A held key auto-repeats at ~30ms intervals (< the 100ms flush gap) and can no longer accumulate ≥4 junk chars that flush as a bogus "scan".

## Fix 3 (Minor) — document CR suffix

**File:** `docs/web.md` §8 Key Conventions, convention 8

**Change:** Appended one sentence: "The physical scanner must be programmed with an Enter (CR) suffix for the keyboard-wedge input to flush."

**Effect:** Documents that scanners configured without an Enter suffix never flush until the next keystroke, since the implementation assumes an Enter (CR) suffix.

## Commands

```
cd apps/web && pnpm lint && pnpm build   # both exit 0
```

## Output evidence

- Lint: `> eslint .` completed with no errors (exit 0).
- Build: `✓ Compiled successfully in 2.8s`, `Linting and checking validity of types ...` passed, `✓ Generating static pages (18/18)`, `EXIT=0`.

## Not in scope (deferred per review)

- ARIA-textbox/shadow-DOM hardening of `isEditableTarget`.
- Adding a test framework to `apps/web`.

## Commit

`fix(web): prevent wedge Enter default action, ignore key auto-repeat, document CR suffix`
