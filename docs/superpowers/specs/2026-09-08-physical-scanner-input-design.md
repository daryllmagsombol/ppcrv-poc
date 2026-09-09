# Design: Physical Scanner Input for ER Scanner & Compare

**Date:** 2026-09-08
**Status:** Approved (Approach A — document-level keyboard-wedge hook)

## Problem

`/qr-scanner` (ER Scanner) and `/compare` scan VCM receipt QR codes using the device
camera only. Volunteers with a physical QR/Barcode scanner (HID keyboard-wedge type —
types decoded text as rapid keystrokes ending with Enter) have no way to use it.

## Goal

Add the physical scanner as an **additional** input source. Camera scanning must remain
fully functional and unchanged. Physical scans must behave **identically** to camera
scans: same `onScan → pendingText → Confirm/Re-scan` flow, same `classifyQr()`
categorization, same duplicate-category rejection, same progress tracking, same
parse/compare API calls.

## Key Insight

Everything downstream of "a QR was decoded" in both pages is source-agnostic: pages
consume `handleScanResult(decodedText)`. A keyboard-wedge scanner emits the decoded
text as keystrokes, so capturing those keystrokes at the document level and feeding the
result into the existing `onScan` path gives full parity with zero changes to the camera
module.

## Decisions (confirmed with user)

1. **Scanner type:** HID keyboard-wedge (types text fast, Enter suffix).
2. **Pending-scan behavior:** while a scan is pending confirmation
   (`pendingText` set), new wedge input is **ignored** — matches camera parity where
   detection is locked until Confirm/Re-scan.
3. Duplicate category scans (e.g. NATIONAL twice) are already silently ignored by both
   pages via `qrData.has(cat)`; the wedge path inherits this for free.

## Architecture

### New files (in `apps/web/src/app/(main)/compare/components/qr-scanner/`)

#### 1. `wedge-buffer.ts` — pure buffer/flush logic (no React, no DOM)

```ts
export interface WedgeBufferState { chars: string; lastAt: number | null }
export interface WedgeFeedResult { state: WedgeBufferState; flushed: string | null }
export function feedWedgeKeystroke(
  state: WedgeBufferState,
  input: { key: string; now: number },
  opts: { flushGapMs: number; minChars: number },
): WedgeFeedResult
```

Rules:
- **Enter** → flush buffer if `chars.length >= minChars`; always reset buffer.
- **Printable char** (`key.length === 1`) → if gap since `lastAt > flushGapMs`, flush
  stale buffer first (if long enough), then start fresh buffer with this char;
  otherwise append.
- **Any other key** (modifiers, arrows, Tab, …) → ignored, state unchanged.

Constants: `WEDGE_FLUSH_GAP_MS = 100` (wedge bursts arrive < ~10ms/char; humans are
slower), `WEDGE_MIN_CHARS = 4`. Overridable via `opts` for tests.

#### 2. `use-keyboard-wedge.ts` — React hook

```ts
export function useKeyboardWedgeScanner(params: {
  enabled: boolean;
  onScan: (text: string) => void;
  flushGapMs?: number;
  minChars?: number;
}): void
```

- `useEffect` subscribes a `keydown` listener on `document` while `enabled`.
- Ignores events when the event target is `<input>/<textarea>/<select>` or
  `contentEditable` (defensive; scanning pages have no text fields).
- Ignores events with `ctrlKey || metaKey || altKey`.
- Feeds each event into `feedWedgeKeystroke`; on `flushed`, fires haptic pulse and
  calls `onScan(text)`.
- `onScan` stored in a ref so the listener is not re-subscribed on identity changes.
- Buffer is **cleared when `enabled` flips false** (prevents stale capture across
  confirm/re-scan cycles) and on unmount.

#### 3. `haptics.ts` — extracted `hapticPulse()`

Moved out of `index.tsx` so both the camera path and the wedge hook share one
implementation. `index.tsx` imports it (behavior unchanged).

### Modified files (2–3 lines each)

#### `apps/web/src/app/(main)/qr-scanner/page.tsx` and `compare/page.tsx`

```ts
useKeyboardWedgeScanner({
  enabled: stage === 'scanning' && !pendingText,
  onScan: handleScanResult,
});
```

The camera (`QRScanner`) keeps running the whole time; both sources can be used
interchangeably and in any order.

## Data Flow (physical scan)

```
Scanner hardware → OS keystrokes → document keydown
  → feedWedgeKeystroke buffer → Enter → flushed text
  → hapticPulse() → handleScanResult(text)   [same function as camera path]
  → setPendingText → QRScanner Confirm UI (Confirm / Re-scan / Back)
  → classifyQr → qrData map → parse/compare API (unchanged)
```

## What does NOT change

- `QRScanner` component, `state-machine.ts`, `use-camera.ts`, `use-qr-decoder.ts`,
  decoders, `qr-overlay.tsx`, `geometry.ts` — untouched (only `index.tsx` swaps its
  local `hapticPulse` for the shared import).
- API contracts, classification, upload/compare flows, middleware, styling — untouched.

## Error Handling

- Short/stray keystroke bursts (< `minChars`) are discarded — no false scans from
  accidental typing.
- Scanners configured without an Enter suffix: a stale buffer is flushed at the start
  of the next burst (gap rule). TODO: confirm — scanner suffix config could not be
  determined from source; Enter-suffix (factory default CR) is assumed.
- No new user-facing error states: wedge input cannot fail at the UI level; camera
  errors continue to surface through the existing `onError` path.

## Testing

`apps/web` has no test framework configured (excluded from Sonar coverage per AGENTS.md).
`wedge-buffer.ts` is deliberately pure so it can be unit-tested the moment a framework
is added. Verification for this change:

1. `pnpm lint` and `tsc --noEmit` (or `pnpm build`) pass.
2. Manual: with the physical scanner — scan Metadata, NATIONAL, PARTY LIST on
   `/qr-scanner` and `/compare`; confirm Confirm/Re-scan/Back behave as with camera;
   confirm duplicate and pending-scan gating; confirm camera scanning still works
   alongside.
3. Sample QR payloads for manual testing can be taken from `/sample-csv` in the repo.

## Risks & Mitigations

| Risk | Mitigation |
|---|---|
| Stray typed text captured as a scan | Burst-timing + `minChars` + modifier-key filters |
| Regression in camera flow | No camera file logic changes; only haptics extraction |
| Focus/Enter re-clicking focused buttons | Pages have no forms during scanning; buffer still classifies; Enter-scan yields same text as camera path |
| Mobile keyboards interfering | Target-element guard ignores input/textarea; no hidden input is used (why Approach B was rejected) |
