# Physical Scanner Input (ER Scanner & Compare) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a physical HID keyboard-wedge QR/Barcode scanner as an additional input source on `/qr-scanner` and `/compare`, feeding the exact same scan flow as the camera.

**Architecture:** A document-level `keydown` listener (React hook) buffers rapid keystroke bursts and flushes on Enter (or on a >100ms inter-keystroke gap), then calls the pages' existing `handleScanResult(decodedText)` so detection, Confirm/Re-scan UI, classification, and API calls behave identically to camera scans. Camera module logic is untouched.

**Tech Stack:** TypeScript + React 19 (Next.js 15 App Router, client components). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-09-08-physical-scanner-input-design.md`

## Global Constraints

- `apps/web` has **no test framework** (excluded from Sonar coverage per AGENTS.md) — verification is `pnpm --filter @pprcv/web lint` and `pnpm --filter @pprcv/web build` (Next build type-checks). TDD steps are therefore adapted to "create → lint → build" verification.
- No new npm dependencies.
- No hex literals outside `src/design-tokens/**` / `tailwind.config.ts` (ESLint enforces).
- Kebab-case file names; `Readonly<{...}>` for component props; `'use client'` at top of hook/component files.
- Do not modify: `state-machine.ts`, `use-camera.ts`, `use-qr-decoder.ts`, decoders/, `qr-overlay.tsx`, `geometry.ts`.
- Wedge constants: `WEDGE_FLUSH_GAP_MS = 100`, `WEDGE_MIN_CHARS = 4`.
- Pending-scan gating: wedge input is ignored while `pendingText` is set (`enabled: stage === 'scanning' && !pendingText`).

## File Structure

```
apps/web/src/app/(main)/compare/components/qr-scanner/
├── wedge-buffer.ts           # NEW  pure keystroke buffer/flush logic (no React/DOM)
├── haptics.ts                # NEW  extracted hapticPulse() (moved from index.tsx)
├── use-keyboard-wedge.ts     # NEW  React hook: document keydown → onScan
└── index.tsx                 # MODIFY: import hapticPulse from './haptics', drop local copy
apps/web/src/app/(main)/qr-scanner/page.tsx    # MODIFY: +hook call +import
apps/web/src/app/(main)/compare/page.tsx       # MODIFY: +hook call +import
docs/web.md                                     # MODIFY: document new input source
```

---

### Task 1: Wedge buffer (pure logic) + haptics extraction

**Files:**
- Create: `apps/web/src/app/(main)/compare/components/qr-scanner/wedge-buffer.ts`
- Create: `apps/web/src/app/(main)/compare/components/qr-scanner/haptics.ts`
- Modify: `apps/web/src/app/(main)/compare/components/qr-scanner/index.tsx:31-39` (remove local `hapticPulse`, import shared)

**Interfaces:**
- Produces: `feedWedgeKeystroke(state: WedgeBufferState, input: { key: string; now: number }, opts?: { flushGapMs?: number; minChars?: number }): WedgeFeedResult` where `WedgeBufferState = { chars: string; lastAt: number | null }` and `WedgeFeedResult = { state: WedgeBufferState; flushed: string | null }`; constants `WEDGE_FLUSH_GAP_MS`, `WEDGE_MIN_CHARS`; `hapticPulse(): void`. Task 2 consumes all of these.

- [ ] **Step 1: Create `haptics.ts`**

```ts
/** Shared haptic feedback — used by the camera scanner and the keyboard-wedge hook. */
export function hapticPulse() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(50);
    }
  } catch {
    // ignore
  }
}
```

- [ ] **Step 2: Update `index.tsx` to use the shared `hapticPulse`**

In `index.tsx`, delete the local function (lines 31-39):

```ts
function hapticPulse() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(50);
    }
  } catch {
    // ignore
  }
}
```

and add to the imports at the top:

```ts
import { hapticPulse } from './haptics';
```

No other change to `index.tsx`.

- [ ] **Step 3: Create `wedge-buffer.ts`**

```ts
/** Pure keystroke buffer for HID keyboard-wedge scanners.
    A wedge "types" decoded text as a rapid burst (~1-10ms/char) ending with
    Enter. A human types far slower, so a >flushGapMs gap between keystrokes
    marks a stale burst, and Enter flushes the buffer. Bursts shorter than
    minChars are discarded (stray typing protection). */

export interface WedgeBufferState {
  chars: string;
  lastAt: number | null;
}

export interface WedgeFeedResult {
  state: WedgeBufferState;
  /** Non-null when a complete scan burst was flushed (>= minChars). */
  flushed: string | null;
}

export const WEDGE_FLUSH_GAP_MS = 100;
export const WEDGE_MIN_CHARS = 4;

const EMPTY_STATE: WedgeBufferState = { chars: '', lastAt: null };

export function feedWedgeKeystroke(
  state: WedgeBufferState,
  input: { key: string; now: number },
  opts: { flushGapMs?: number; minChars?: number } = {},
): WedgeFeedResult {
  const flushGapMs = opts.flushGapMs ?? WEDGE_FLUSH_GAP_MS;
  const minChars = opts.minChars ?? WEDGE_MIN_CHARS;

  if (input.key === 'Enter') {
    return {
      state: EMPTY_STATE,
      flushed: state.chars.length >= minChars ? state.chars : null,
    };
  }

  // Non-printable keys (modifiers, arrows, Tab, …) never touch the buffer.
  if (input.key.length !== 1) {
    return { state, flushed: null };
  }

  const isStale = state.lastAt !== null && input.now - state.lastAt > flushGapMs;
  if (isStale) {
    // New burst begins — flush the previous burst if it was long enough.
    return {
      state: { chars: input.key, lastAt: input.now },
      flushed: state.chars.length >= minChars ? state.chars : null,
    };
  }

  return {
    state: { chars: state.chars + input.key, lastAt: input.now },
    flushed: null,
  };
}
```

- [ ] **Step 4: Lint and build**

Run (from repo root): `pnpm --filter @pprcv/web lint && pnpm --filter @pprcv/web build`
Expected: lint passes with no new errors; build completes (type-check passes).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/app/\(main\)/compare/components/qr-scanner/haptics.ts \
        apps/web/src/app/\(main\)/compare/components/qr-scanner/wedge-buffer.ts \
        apps/web/src/app/\(main\)/compare/components/qr-scanner/index.tsx
git commit -m "feat(web): add wedge keystroke buffer and extract shared haptics"
```

---

### Task 2: `useKeyboardWedgeScanner` hook

**Files:**
- Create: `apps/web/src/app/(main)/compare/components/qr-scanner/use-keyboard-wedge.ts`

**Interfaces:**
- Consumes: `feedWedgeKeystroke`, `WedgeBufferState` (Task 1); `hapticPulse` (Task 1).
- Produces: `useKeyboardWedgeScanner(params: { enabled: boolean; onScan: (text: string) => void; flushGapMs?: number; minChars?: number }): void`. Task 3 consumes this.

- [ ] **Step 1: Create `use-keyboard-wedge.ts`**

```ts
'use client';

import { useEffect, useState } from 'react';
import { feedWedgeKeystroke, type WedgeBufferState } from './wedge-buffer';
import { hapticPulse } from './haptics';

export interface KeyboardWedgeScannerParams {
  /** Only capture keystrokes while true (e.g. scanning stage, no pending scan). */
  enabled: boolean;
  /** Called with the flushed text — same callback the camera path uses. */
  onScan: (text: string) => void;
  flushGapMs?: number;
  minChars?: number;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/**
 * Captures HID keyboard-wedge scanner input at document level and feeds the
 * decoded text into the same onScan path as the camera. The keystroke buffer
 * lives inside the effect, so it is discarded whenever `enabled` flips false
 * or the hook unmounts — no stale capture across Confirm/Re-scan cycles.
 */
export function useKeyboardWedgeScanner(params: Readonly<KeyboardWedgeScannerParams>): void {
  const { enabled, onScan, flushGapMs, minChars } = params;

  useEffect(() => {
    if (!enabled) return;

    let buffer: WedgeBufferState = { chars: '', lastAt: null };

    function handleKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const result = feedWedgeKeystroke(
        buffer,
        { key: event.key, now: event.timeStamp },
        { flushGapMs, minChars },
      );
      buffer = result.state;
      if (result.flushed) {
        hapticPulse();
        onScan(result.flushed);
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled, onScan, flushGapMs, minChars]);
}
```

Note: `event.timeStamp` (ms since navigation start) is used for gap math — only deltas of this same clock are compared, so the origin doesn't matter. The pages pass a stable `useCallback` `onScan`, so the listener is not resubscribed per frame.

- [ ] **Step 2: Lint and build**

Run (from repo root): `pnpm --filter @pprcv/web lint && pnpm --filter @pprcv/web build`
Expected: both pass.

- [ ] **Step 3: Commit**

```bash
git add apps/web/src/app/\(main\)/compare/components/qr-scanner/use-keyboard-wedge.ts
git commit -m "feat(web): add useKeyboardWedgeScanner hook"
```

---

### Task 3: Page integration + docs

**Files:**
- Modify: `apps/web/src/app/(main)/qr-scanner/page.tsx` (import + hook call after `handleScanResult`, ~line 82)
- Modify: `apps/web/src/app/(main)/compare/page.tsx` (import + hook call after `handleScanResult`, ~line 84)
- Modify: `docs/web.md` (§2 QR row, §3.1 qr-scanner folder listing, §8 convention 8)

**Interfaces:**
- Consumes: `useKeyboardWedgeScanner({ enabled, onScan })` (Task 2).

- [ ] **Step 1: Wire the hook into `qr-scanner/page.tsx`**

Add import (next to the existing `classify` import):

```ts
import { useKeyboardWedgeScanner } from '@/app/(main)/compare/components/qr-scanner/use-keyboard-wedge';
```

Immediately **after** the `handleScanResult` definition (after line 82), add:

```ts
  // Physical HID keyboard-wedge scanner — feeds the same flow as the camera.
  useKeyboardWedgeScanner({
    enabled: stage === 'scanning' && !pendingText,
    onScan: handleScanResult,
  });
```

- [ ] **Step 2: Wire the hook into `compare/page.tsx`**

Add import (next to the existing `classify` import):

```ts
import { useKeyboardWedgeScanner } from './components/qr-scanner/use-keyboard-wedge';
```

Immediately **after** the `handleScanResult` definition (after line 84), add:

```ts
  // Physical HID keyboard-wedge scanner — feeds the same flow as the camera.
  useKeyboardWedgeScanner({
    enabled: stage === 'scanning' && !pendingText,
    onScan: handleScanResult,
  });
```

- [ ] **Step 3: Update `docs/web.md`**

- §2 table, "QR decoding" row → append: `; physical HID keyboard-wedge scanners captured by use-keyboard-wedge.ts (document-level keydown buffer, flush on Enter/>100ms gap)`
- §3.1 route tree, the `compare/components/qr-scanner/` line → append `use-keyboard-wedge.ts, wedge-buffer.ts, haptics.ts` to the module list
- §8, convention 8 → append: `Physical keyboard-wedge scanners are an additional input source: the hook feeds flushed text into the same onScan → pendingText → Confirm flow as the camera; input is ignored while a scan is pending confirmation.`

- [ ] **Step 4: Lint and build**

Run (from repo root): `pnpm --filter @pprcv/web lint && pnpm --filter @pprcv/web build`
Expected: both pass; no type errors.

- [ ] **Step 5: Manual verification checklist (requires the physical scanner + `pnpm dev`)**

Confirm on both `/qr-scanner` and `/compare`, with camera still working:
1. Scanning Metadata → NATIONAL → PARTY LIST (or LOCAL) via physical scanner fills `CategoryProgress` exactly like camera scans; Confirm UI appears after each scan.
2. Confirm / Re-scan / Back buttons behave as with camera scans.
3. Scanning a category already captured is silently ignored (`qrData.has(cat)` guard).
4. Scanning while a scan is pending confirmation is ignored (gated by `!pendingText`).
5. "Show Scanned Data" (ER Scanner) → parse → upload flow completes; "Compare Results" (Compare) → compare flow completes.
6. Camera scanning still works before/after/interleaved with wedge scans.
7. Typing < 4 random characters on the keyboard during scanning produces no scan.

Sample payloads for browser-less sanity checks: CSV files in `/sample-csv` (repo root) — TODO: confirm — sample-csv holds ETL reference data, not QR payloads; manual QR testing uses real receipts or the existing camera-scanned payloads.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/app/\(main\)/qr-scanner/page.tsx \
        apps/web/src/app/\(main\)/compare/page.tsx \
        docs/web.md
git commit -m "feat(web): enable physical scanner input on ER Scanner and Compare"
```

---

## Self-Review Notes

- **Spec coverage:** wedge-buffer ✅ (Task 1), haptics extraction ✅ (Task 1), hook ✅ (Task 2), both pages ✅ + gating ✅ + docs ✅ (Task 3), verification ✅ (Tasks 1-3 + manual checklist). Camera files untouched ✅.
- **Type consistency:** `feedWedgeKeystroke` signature identical between Task 1 definition and Task 2 usage; `useKeyboardWedgeScanner` params identical between Task 2 and Task 3.
- **No placeholders** other than the intentional `TODO: confirm` about sample-csv QR payloads (unknown from source, flagged per user rule).
