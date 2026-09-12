# Camera-less QR Scanning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the QR scanning page usable when the camera is unavailable (disabled, missing, busy, or permission denied) by showing a black viewfinder and keeping the physical keyboard-wedge scanner live.

**Architecture:** Camera failures currently propagate from `useCamera` through `QRScanner`'s `onError` to the page, which flips to `stage === 'error'` and disables wedge scanning. The fix contains camera failure inside `QRScanner` in one shared file; the pages are untouched (minimal-change scope per spec).

**Tech Stack:** Next.js 15 (App Router, client components), TypeScript, React hooks.

**Spec:** `docs/superpowers/specs/2026-09-12-camera-less-qr-scanning-design.md` (approved)

## Global Constraints

- Silence ALL camera errors — no camera failure may reach the page error stage (spec decision 1).
- Status line when camera unavailable must read exactly: `Camera Unavailable, use Physical QR code scanner` (spec decision 2).
- Minimal change only — keep `onError` prop, page `handleScannerError` wiring, and page troubleshooting lists untouched (spec decision 3).
- No automated web test harness exists (`apps/web` has no test script; frontend excluded from Sonar coverage per AGENTS.md) — automated verification is `eslint` + `tsc --noEmit`; manual walkthrough documents the rest.
- Code style: no comments beyond what exists; do not reformat unrelated code.

---

### Task 1: Contain camera failure inside QRScanner

**Files:**
- Modify: `apps/web/src/app/(main)/compare/components/qr-scanner/index.tsx:153-156` (delete effect) and `:248-252` (status line)

**Interfaces:**
- Consumes: `useCamera()` result — `camera.error: string | null`, `camera.ready: boolean` (from `./use-camera`, unchanged).
- Produces: no interface change. `QRScannerProps.onError` remains declared but is never invoked; `/qr-scanner` and `/compare` pages compile unchanged.

- [ ] **Step 1: Delete the error-surfacing effect**

In `apps/web/src/app/(main)/compare/components/qr-scanner/index.tsx`, remove these four lines (plus their preceding comment) exactly:

```tsx
  // Surface camera errors to parent.
  useEffect(() => {
    if (camera.error) onError?.(camera.error);
  }, [camera.error, onError]);
```

The effect sits between the `useQrDecoder` wiring and the "Start/stop camera with scanning" effect. After removal, camera errors set `camera.error` internally but nothing propagates to the pages — `stage` stays `'scanning'` and `useKeyboardWedgeScanner` stays enabled.

- [ ] **Step 2: Return the unavailable status text**

In the same file, change `renderStatusMessage()` from:

```tsx
  function renderStatusMessage(): string | null {
    if (!camera.ready && !camera.error) return 'Starting camera...';
    if (camera.ready) return 'Point camera at QR code on VCM receipt';
    return null;
  }
```

to:

```tsx
  function renderStatusMessage(): string | null {
    if (!camera.ready && !camera.error) return 'Starting camera...';
    if (camera.ready) return 'Point camera at QR code on VCM receipt';
    return 'Camera Unavailable, use Physical QR code scanner';
  }
```

The signature stays `string | null` (the `null` branch is now unreachable but the type is untouched per minimal change).

- [ ] **Step 3: Run lint**

Run: `pnpm --filter web lint` (or `pnpm lint` inside `apps/web`)
Expected: no errors. `onError` stays destructured but unused — `tsconfig.json` has no `noUnusedLocals`/`noUnusedParameters` and eslint-config-next does not flag it (params after it are used, so `args: after-used` does not apply).

- [ ] **Step 4: Run typecheck**

Run: `npx tsc --noEmit` inside `apps/web`
Expected: no errors.

- [ ] **Step 5: Manual walkthrough (dev server, needs HTTPS certs at repo root `certs/localhost*.pem`)**

Run: `pnpm --filter web dev`
Expected behavior, on both `/qr-scanner` and `/compare` as VOLUNTEER:
1. Start Scanning → camera permission prompt appears (unchanged while prompt is pending: spinner + "Starting camera...").
2. Deny permission → page does NOT switch to the error screen; viewfinder is a black box with the animated search line; status line reads `Camera Unavailable, use Physical QR code scanner`.
3. Type a long burst of text ending with Enter (simulating a wedge scanner; must be ≥ `WEDGE_MIN_CHARS` chars) → haptic pulse, detected pill + Confirm/Re-scan buttons appear, Confirm flows exactly as camera scans do.
4. Re-scan → back to black-box searching state; wedge input works again.
5. No device camera available (or camera busy) → same black-box behavior as denial.

If the sandbox/dev environment cannot run a browser, state that this step was not executed rather than claiming success.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/app/(main)/compare/components/qr-scanner/index.tsx
git commit -m "feat(web): keep QR scanning usable when camera is unavailable"
```
