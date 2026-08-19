'use client';

import { useCallback, useEffect, useRef } from 'react';
import { BarcodeDetectorDecoder } from './decoders/barcode-detector';
import { JsQrDecoder } from './decoders/jsqr-decoder';
import type { DetectedQr, QrDecoder } from './decoders/types';

export interface UseQrDecoderArgs {
  enabled: boolean;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  /** Called on each decode attempt. `null` means no QR found this cycle.
   * The loop stays running while `enabled` is true so the caller can use
   * the per-frame results to drive a tracking overlay. */
  onDecode: (result: DetectedQr | null) => void;
  /** Called once when the decoder is initialized, with whether the chosen
   * decoder supports high-resolution capture efficiently (native). The
   * caller can use this to right-size camera constraints. */
  onDecoderReady?: (isNative: boolean) => void;
}

interface ActiveLoop {
  raf: number | null;
  lastDecodeAt: number;
  stopped: boolean;
}

const STEADY_INTERVAL_MS = 100; // back-off interval once QR position is stable
const STEADY_TOLERANCE_PX = 2; // ±2px movement window for "stable"
const STEADY_MIN_CONSECUTIVE = 3; // require 3 consecutive stable decodes

function pointsEqualWithin(
  a: DetectedQr['cornerPoints'] | null,
  b: DetectedQr['cornerPoints'] | null,
  tol: number,
): boolean {
  if (!a || !b || a.length !== 4 || b.length !== 4) return false;
  for (let i = 0; i < 4; i++) {
    if (Math.abs(a[i].x - b[i].x) > tol || Math.abs(a[i].y - b[i].y) > tol) {
      return false;
    }
  }
  return true;
}

export function useQrDecoder({ enabled, videoRef, onDecode, onDecoderReady }: UseQrDecoderArgs) {
  const decoderRef = useRef<QrDecoder | null>(null);
  const loopRef = useRef<ActiveLoop | null>(null);
  const onDecodeRef = useRef(onDecode);
  onDecodeRef.current = onDecode;
  const onDecoderReadyRef = useRef(onDecoderReady);
  onDecoderReadyRef.current = onDecoderReady;

  // Steady-state back-off state (lives inside the loop, not React state)
  const trackingModeRef = useRef(false);
  const lastPointsRef = useRef<DetectedQr['cornerPoints'] | null>(null);
  const stableCountRef = useRef(0);
  const usingSteadyIntervalRef = useRef(false);

  const stop = useCallback(() => {
    const loop = loopRef.current;
    if (loop) {
      loop.stopped = true;
      if (loop.raf !== null) {
        cancelAnimationFrame(loop.raf);
        loop.raf = null;
      }
    }
    loopRef.current = null;
    // Reset steady-state refs
    trackingModeRef.current = false;
    lastPointsRef.current = null;
    stableCountRef.current = 0;
    usingSteadyIntervalRef.current = false;
  }, []);

  /** Reset steady-state counters (call when entering tracking). */
  const resetSteady = useCallback(() => {
    lastPointsRef.current = null;
    stableCountRef.current = 0;
    usingSteadyIntervalRef.current = false;
  }, []);

  /** Inform the decoder that the QR has been acquired (tracking starts). */
  const setTracking = useCallback((tracking: boolean) => {
    trackingModeRef.current = tracking;
    const decoder = decoderRef.current;
    if (decoder?.setTrackingMode) decoder.setTrackingMode(tracking);
    if (tracking) {
      // Don't reset steady-state here — let the next decode establish a
      // baseline. Steady-state back-off is purely a runtime optimization.
    } else {
      resetSteady();
    }
  }, [resetSteady]);

  useEffect(() => {
    if (!enabled) {
      stop();
      return;
    }
    let cancelled = false;
    (async () => {
      const native = new BarcodeDetectorDecoder();
      let chosen: QrDecoder;
      let isNative = false;
      try {
        if (native.isSupported()) {
          chosen = native;
          isNative = true;
        } else {
          chosen = new JsQrDecoder();
        }
      } catch {
        chosen = new JsQrDecoder();
      }
      if (!chosen.isSupported()) {
        chosen = new JsQrDecoder();
        isNative = false;
      }
      if (cancelled) {
        chosen.dispose?.();
        return;
      }
      decoderRef.current = chosen;
      // Notify caller so it can right-size camera constraints for jsQR path
      onDecoderReadyRef.current?.(isNative);

      const baseInterval = isNative ? 33 : 66;
      const loop: ActiveLoop = { raf: null, lastDecodeAt: 0, stopped: false };
      loopRef.current = loop;

      /** Attempt one decode; decode errors and empty results become null. */
      const safeDecode = async (video: HTMLVideoElement): Promise<DetectedQr | null> => {
        let result: DetectedQr | null = null;
        try {
          const r = await chosen.decode(video);
          if (r?.text) result = r;
        } catch {
          // ignore decode errors → treat as null
        }
        return result;
      };

      /** Advance the steady-state back-off counters based on the latest decode. */
      const updateSteadyState = (result: DetectedQr | null): void => {
        if (trackingModeRef.current && result) {
          if (pointsEqualWithin(result.cornerPoints, lastPointsRef.current, STEADY_TOLERANCE_PX)) {
            stableCountRef.current += 1;
            if (stableCountRef.current >= STEADY_MIN_CONSECUTIVE) {
              usingSteadyIntervalRef.current = true;
            }
          } else {
            stableCountRef.current = 0;
            usingSteadyIntervalRef.current = false;
          }
          lastPointsRef.current = result.cornerPoints;
        } else if (!result) {
          // Lost the QR — reset steady-state so we aggressively re-acquire
          stableCountRef.current = 0;
          usingSteadyIntervalRef.current = false;
        }
      };

      const run = async (now: number) => {
        if (loop.stopped) return;
        const video = videoRef.current;
        if (!video || video.readyState < 2) {
          loop.raf = requestAnimationFrame(run);
          return;
        }
        const interval = usingSteadyIntervalRef.current
          ? Math.max(baseInterval, STEADY_INTERVAL_MS)
          : baseInterval;
        if (now - loop.lastDecodeAt >= interval) {
          loop.lastDecodeAt = now;
          const result = await safeDecode(video);
          if (!loop.stopped) {
            // Steady-state back-off: only relevant in tracking mode
            updateSteadyState(result);
            onDecodeRef.current(result);
          }
        }
        if (!loop.stopped) loop.raf = requestAnimationFrame(run);
      };
      loop.raf = requestAnimationFrame(run);
    })();
    return () => {
      cancelled = true;
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    return () => {
      stop();
      decoderRef.current?.dispose?.();
      decoderRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { setTracking };
}