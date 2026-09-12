# Design: Camera-less QR scanning (black viewfinder fallback)

**Date:** 2026-09-12
**Scope:** `apps/web` only — shared `QRScanner` component used by `/qr-scanner` and `/compare`.

## Problem

When a volunteer starts scanning, the browser requests camera permission. If the
camera is disabled, missing, busy, or permission is denied, `useCamera` sets
`camera.error`, which `QRScanner` surfaces to the page via `onError`
(`qr-scanner/index.tsx:153-156`). Both pages flip to `stage === 'error'`, which
removes the scanner UI and — critically — disables the physical HID
keyboard-wedge scanner (`useKeyboardWedgeScanner` is only enabled while
`stage === 'scanning'`). A volunteer with a physical QR scanner is then unable
to scan at all.

## Goal

Scanning must always be possible. If the camera is unavailable for any reason,
the QR scanning page stays up with a black viewfinder; the volunteer uses a
physical scanner (keyboard wedge), which feeds the same flow as the camera.

## Decisions (user-confirmed)

1. **Silence ALL camera errors** — permission denied, no camera found, camera
   busy, insecure connection (HTTPS), unsupported resolution, Camera API
   unavailable. No camera failure may reach the page error stage.
2. **Status line** when the camera is unavailable:
   `Camera Unavailable, use Physical QR code scanner`.
3. **Minimal change only** — keep the `onError` prop, page-level
   `handleScannerError` wiring, and the page troubleshooting lists untouched
   (they become unreachable for camera errors but are left in place).

## Change

Single file: `apps/web/src/app/(main)/compare/components/qr-scanner/index.tsx`

1. Delete the effect that surfaces `camera.error` to the parent
   (`onError?.(camera.error)`, lines 153-156).
2. In `renderStatusMessage()`, replace the final `return null` with
   `return 'Camera Unavailable, use Physical QR code scanner'`.

## Why nothing else changes (verified against source)

- Viewfinder container already has `bg-black` (`index.tsx:300`) → renders as a
  black box; the overlay search-line animation keeps running in `searching`
  state, matching the camera-available appearance.
- Spinner overlay condition (`index.tsx:338`) already excludes `camera.error` →
  spinner shows only while the permission prompt is pending; after failure the
  box is plain black with the overlay animation.
- Decoder loop idles safely when `video.readyState < 2`
  (`use-qr-decoder.ts:167-170`) — no frames, no errors, negligible CPU cost.
- Keyboard-wedge hook stays enabled because the page never leaves
  `stage === 'scanning'`; it feeds the identical
  `onScan → pendingText → Confirm/Re-scan` flow.
- `friendlyError` strings in `use-camera.ts` become purely internal state (still
  used to drive the status line / suppress the spinner).

## Known consequence (accepted)

If a volunteer denies camera permission mid-session, the camera will not
re-prompt until the page is refreshed; black-box + physical scanner is the
session's mode from then on. No retry UI is added (minimal-change scope).

## Documentation note (stale docs, not fixed here)

`docs/web.md` and `docs/superpowers/specs/2026-08-26-qr-scanner-page-design.md`
say the scanner subsystem lives at `src/components/qr-scanner/`; in source it is
still at `app/(main)/compare/components/qr-scanner/`. Left as-is.

## Verification

- `pnpm lint` in `apps/web` and `npx tsc --noEmit`.
- Manual walkthrough (needs a dev server + HTTPS for camera): start scanning,
  deny permission → black viewfinder with status text, wedge input produces a
  pending scan; Confirm/Re-scan work as before.
- No automated web test harness exists (frontend excluded from Sonar coverage
  per AGENTS.md); the CSV samples in `/sample-csv` are not applicable to this
  web-only change.
