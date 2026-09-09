'use client';

import { useEffect } from 'react';
import {
  feedWedgeKeystroke,
  WEDGE_FLUSH_GAP_MS,
  WEDGE_MIN_CHARS,
  type WedgeBufferState,
} from './wedge-buffer';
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
 * decoded text into the same onScan path as the camera. A wedge types an
 * embedded newline in a multi-line QR payload as an Enter key, so the flush
 * is a silence timer: after `flushGapMs` without a keystroke the whole burst
 * (all lines) is flushed at once — byte-identical to a camera decode. The
 * keystroke buffer lives inside the effect, so it is discarded whenever
 * `enabled` flips false or the hook unmounts — no stale capture across
 * Confirm/Re-scan cycles.
 */
export function useKeyboardWedgeScanner(params: Readonly<KeyboardWedgeScannerParams>): void {
  const { enabled, onScan, flushGapMs, minChars } = params;

  useEffect(() => {
    if (!enabled) return;

    let buffer: WedgeBufferState = { chars: '', lastAt: null };
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    /** Flush the buffered burst. Strips the scanner's terminating CR (one
     * trailing newline — not part of the QR content) so the text handed to
     * onScan matches what the camera decoder produces for the same code. */
    function flushNow() {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      const text = buffer.chars;
      buffer = { chars: '', lastAt: null };
      if (text.length >= (minChars ?? WEDGE_MIN_CHARS)) {
        hapticPulse();
        onScan(text.replace(/\n$/, ''));
      }
    }

    function armFlushTimer() {
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = setTimeout(flushNow, flushGapMs ?? WEDGE_FLUSH_GAP_MS);
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.repeat) return;
      if (isEditableTarget(event.target)) return;
      if (event.key === 'Enter') event.preventDefault();
      const result = feedWedgeKeystroke(
        buffer,
        { key: event.key, now: event.timeStamp },
        { flushGapMs, minChars },
      );
      buffer = result.state;
      if (result.flushed) {
        // Stale-burst flush (defense-in-depth if the silence timer missed it).
        hapticPulse();
        onScan(result.flushed.replace(/\n$/, ''));
      }
      armFlushTimer();
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
    };
  }, [enabled, onScan, flushGapMs, minChars]);
}
