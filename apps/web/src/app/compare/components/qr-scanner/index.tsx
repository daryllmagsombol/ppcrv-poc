'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { DetectedQr, Point } from './decoders/types';
import { QrOverlay } from './qr-overlay';
import { useCamera } from './use-camera';
import { useQrDecoder } from './use-qr-decoder';
import { useOverlayStateMachine } from './state-machine';
import type { Size } from './geometry';

export interface QRScannerProps {
  onScan: (decodedText: string) => void;
  onError?: (error: string) => void;
  scanning: boolean;
  /** When set, a QR has been detected and is awaiting user confirmation */
  detectedText?: string;
  /** Label for the confirm button (e.g. "Confirm & Next (Slot 2)") */
  confirmLabel?: string;
  /** Called when user confirms the detected QR */
  onConfirm?: () => void;
  /** Called when user rejects the detected QR to re-scan */
  onReject?: () => void;
  /** Called when user wants to go back to the previous slot */
  onBack?: () => void;
  /** Whether to show the back button (hide on slot 1) */
  showBack?: boolean;
}

const LOST_TIMEOUT_MS = 500;

function hapticPulse() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(50);
    }
  } catch {
    // ignore
  }
}

export function QRScanner({
  onScan,
  onError,
  scanning,
  detectedText,
  confirmLabel,
  onConfirm,
  onReject,
  onBack,
  showBack,
}: Readonly<QRScannerProps>) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewSize, setViewSize] = useState<Size>({ width: 0, height: 0 });

  // Imperative refs updated every decode frame — no React re-render per frame.
  const pointsRef = useRef<Point[] | null>(null);
  const expectedTextRef = useRef<string | null>(null);
  const lostTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const detectedRef = useRef(false);
  /** Tracks whether the camera was started with high-resolution constraints.
   * Used to avoid re-starting the camera if the decoder already supports it. */
  const decoderReadyRef = useRef<'native' | 'jsqr' | null>(null);
  const cameraStartedRef = useRef(false);
  /** Pending camera start when decoder isn't ready yet */
  const pendingCameraStartRef = useRef(false);

  const camera = useCamera();
  const overlay = useOverlayStateMachine();

  const clearLostTimer = useCallback(() => {
    if (lostTimerRef.current) {
      clearTimeout(lostTimerRef.current);
      lostTimerRef.current = null;
    }
  }, []);

  // setTrackingRef lets us call setTracking after a detect without
  // re-creating the onDecode callback (which would invalidate the rAF loop).
  const setTrackingRef = useRef<((tracking: boolean) => void) | null>(null);

  /** First detect in idle/searching: capture the QR and notify the parent. */
  function handleDecodeIdleOrSearching(result: DetectedQr | null) {
    if (result?.text && !detectedRef.current) {
      detectedRef.current = true;
      expectedTextRef.current = result.text;
      pointsRef.current = result.cornerPoints;
      overlay.acquire(result.cornerPoints);
      hapticPulse();
      onScan(result.text);
      // Tell the decoder to drop to tracking-mode (lower decode cost)
      setTrackingRef.current?.(true);
    }
  }

  /** Tracking: keep the quad fresh while the same QR stays in view. */
  function handleDecodeTracking(result: DetectedQr | null) {
    const ok = result?.text && expectedTextRef.current === result.text;
    if (ok) {
      pointsRef.current = result.cornerPoints;
      clearLostTimer();
    } else {
      lostTimerRef.current ??= setTimeout(() => {
        lostTimerRef.current = null;
        overlay.reacquire();
      }, LOST_TIMEOUT_MS);
    }
  }

  /** Reacquire: resume tracking once the QR is stable again. */
  function handleDecodeReacquire(result: DetectedQr | null) {
    const ok = result?.text && expectedTextRef.current === result.text;
    if (ok) {
      pointsRef.current = result.cornerPoints;
      clearLostTimer();
      overlay.trackAgain();
    }
  }

  const onDecode = useCallback(
    (result: DetectedQr | null) => {
      const state = overlay.state;
      if (state === 'idle' || state === 'searching') {
        handleDecodeIdleOrSearching(result);
        return;
      }
      if (state === 'acquiring') {
        // Brief yellow flash — ignore new points until tracking engages.
        return;
      }
      if (state === 'tracking') {
        handleDecodeTracking(result);
        return;
      }
      if (state === 'reacquire') {
        handleDecodeReacquire(result);
      }
    },
    [overlay, onScan, clearLostTimer],
  );

  // Decoder stays enabled continuously while `scanning` is true, even after
  // a detect — so we can keep refreshing the tracking quad. The hook tells
  // us which decoder was chosen so we can right-size camera constraints.
  const onDecoderReady = useCallback((isNative: boolean) => {
    decoderReadyRef.current = isNative ? 'native' : 'jsqr';
    if (pendingCameraStartRef.current) {
      pendingCameraStartRef.current = false;
      void camera.start({ highResolution: isNative });
      cameraStartedRef.current = true;
    }
  }, [camera]);

  const decoderApi = useQrDecoder({
    enabled: scanning,
    videoRef,
    onDecode,
    onDecoderReady,
  });
  setTrackingRef.current = decoderApi.setTracking;

  // Surface camera errors to parent.
  useEffect(() => {
    if (camera.error) onError?.(camera.error);
  }, [camera.error, onError]);

  // Start/stop camera with scanning.
  useEffect(() => {
    if (scanning) {
      // Wait for the decoder to be chosen so we know whether to request
      // high-resolution capture (native BarcodeDetector) or 720p (jsQR).
      if (decoderReadyRef.current) {
        const isNative = decoderReadyRef.current === 'native';
        void camera.start({ highResolution: isNative });
        cameraStartedRef.current = true;
      } else {
        pendingCameraStartRef.current = true;
      }
    } else {
      pendingCameraStartRef.current = false;
      cameraStartedRef.current = false;
      camera.stop();
      overlay.startSearching();
      // Drop decoder out of tracking mode when scanning stops
      setTrackingRef.current?.(false);
    }
    return () => {
      camera.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning]);

  // Attach/detach the media stream.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (camera.stream && video.srcObject !== camera.stream) {
      video.srcObject = camera.stream;
      video.play().catch(() => {});
    }
    if (!camera.stream && video.srcObject) {
      video.srcObject = null;
    }
  }, [camera.stream]);

  // Observe container size for the overlay canvas.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const rect = container.getBoundingClientRect();
      setViewSize({ width: rect.width, height: rect.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  // When parent clears detectedText (Re-scan pressed), reset internal state.
  useEffect(() => {
    if (!detectedText) {
      detectedRef.current = false;
      expectedTextRef.current = null;
      pointsRef.current = null;
      clearLostTimer();
      overlay.startSearching();
      setTrackingRef.current?.(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detectedText]);

  // Tear down timers on unmount.
  useEffect(() => {
    return () => {
      clearLostTimer();
    };
  }, [clearLostTimer]);

  const handleConfirm = useCallback(() => {
    onConfirm?.();
  }, [onConfirm]);

  const handleRescan = useCallback(() => {
    detectedRef.current = false;
    expectedTextRef.current = null;
    pointsRef.current = null;
    clearLostTimer();
    overlay.reset();
    setTrackingRef.current?.(false);
    onReject?.();
  }, [onReject, overlay, clearLostTimer]);

  const detectedAndTracking = Boolean(detectedText);

  /** Status hint shown below the viewfinder while scanning (before detection). */
  function renderStatusMessage(): string | null {
    if (!camera.ready && !camera.error) return 'Starting camera...';
    if (camera.ready) return 'Point camera at QR code on VCM receipt';
    return null;
  }

  /** Fixed-height slot below the viewfinder — swaps content without layout jump. */
  function renderBottomSlot(): React.ReactNode {
    if (detectedAndTracking) {
      return (
        <div className="flex w-full items-center justify-center gap-2">
          {showBack && (
            <button
              onClick={onBack}
              className="min-h-[44px] min-w-[44px] flex-1 rounded-card border border-border px-3 py-2 text-sm text-title transition hover:bg-zebra"
              type="button"
              aria-label="Go back to previous QR slot"
            >
              ← Back
            </button>
          )}
          <button
            onClick={handleConfirm}
            className="min-h-[44px] flex-[2] rounded-card bg-primary border-2 border-primary px-5 py-2 text-xs font-semibold text-white transition hover:opacity-90"
            type="button"
          >
            {confirmLabel || 'Confirm'}
          </button>
          <button
            onClick={handleRescan}
            className="min-h-[44px] min-w-[44px] flex-1 rounded-card border border-border px-3 py-2 text-sm text-title transition hover:bg-zebra"
            type="button"
          >
            Re-scan
          </button>
        </div>
      );
    }
    if (scanning) {
      return <output className="text-sm text-body">{renderStatusMessage()}</output>;
    }
    return null;
  }

  return (
    <div className="flex w-full max-w-md flex-col items-center gap-3 mx-auto">
      {/* Viewfinder + overlay layers — fixed square size, never changes between states.
           Explicit width + height via viewport units guarantees a constant square
           regardless of flex layout or content changes. The 32px accounts for the
           parent page's px-4 horizontal padding (2 × 16px). */}
      <div className="relative w-full" ref={containerRef}>
        <div
          className="qr-viewfinder overflow-hidden rounded-card border-2 border-title bg-black"
          style={{
            width: 'min(calc(100vw - 32px), 448px)',
            height: 'min(calc(100vw - 32px), 448px)',
          }}
        >
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
            }}
          />
          {viewSize.width > 0 && (
            <QrOverlay
              state={overlay.state}
              pointsRef={pointsRef}
              cameraSize={camera.cameraSize}
              viewSize={viewSize}
            />
          )}

          {/* Compact detected pill — top-left, doesn’t cover the video */}
          {detectedAndTracking && (
            <div className="absolute left-2 top-2 z-10 max-w-[70%] truncate rounded-full bg-green-700/90 px-3 py-1 text-[11px] font-medium text-white shadow">
              ✓ {detectedText?.length ?? 0} chars
            </div>
          )}
        </div>

        {/* Spinner overlay while camera is starting */}
        {scanning && !camera.ready && !camera.error && !detectedText && (
          <div className="absolute inset-0 z-20 flex items-center justify-center rounded-card bg-black/50">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-border border-t-primary" />
          </div>
        )}

        {/* Torch button — available while camera ready and not yet detected */}
        {camera.torchSupported && camera.ready && !detectedText && (
          <button
            onClick={camera.toggleTorch}
            className="absolute bottom-3 right-3 z-30 rounded-full bg-black/60 p-2 text-white backdrop-blur-sm transition hover:bg-black/80"
            aria-label="Toggle flashlight"
            type="button"
          >
            <svg
              aria-hidden="true"
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
            </svg>
          </button>
        )}
      </div>

      {/* Permanent fixed-height slot — content swaps inside, outer height
           never changes between states (prevents layout jump on detection). */}
      <div className="flex w-full min-h-[72px] items-start justify-center pt-2">
        {renderBottomSlot()}
      </div>
    </div>
  );
}