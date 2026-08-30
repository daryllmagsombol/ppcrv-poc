'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Size } from './geometry';

export interface CameraState {
  stream: MediaStream | null;
  ready: boolean;
  error: string | null;
  torchSupported: boolean;
  cameraSize: Size;
}

export interface UseCameraResult extends CameraState {
  start: (opts?: { highResolution?: boolean }) => Promise<void>;
  stop: () => Promise<void>;
  toggleTorch: () => Promise<void>;
}

function friendlyError(err: unknown): string {
  const e = err as { name?: string; message?: string };
  const name = e?.name || '';
  const message = e?.message || String(err);
  if (name === 'NotAllowedError' || /permission/i.test(message)) {
    return 'Camera permission denied. Please allow camera access in your browser settings and refresh the page.';
  }
  if (name === 'NotFoundError' || /not found/i.test(message)) {
    return 'No camera found on this device. Please connect a camera and try again.';
  }
  if (name === 'NotReadableError' || /in use/i.test(message)) {
    return 'Camera is busy or in use by another app. Close other apps using the camera and try again.';
  }
  if (name === 'OverconstrainedError' || /constraint/i.test(message)) {
    return 'Camera does not support the requested resolution. Try a different device.';
  }
  if (name === 'SecurityError' || /secur/i.test(message) || /HTTP/.test(message)) {
    return 'Camera access requires a secure connection (HTTPS). This page must be served over HTTPS.';
  }
  return `Camera error: ${message}`;
}

export function useCamera(): UseCameraResult {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [cameraSize, setCameraSize] = useState<Size>({ width: 0, height: 0 });
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const torchOnRef = useRef(false);

  const stop = useCallback(async () => {
    const s = streamRef.current;
    streamRef.current = null;
    trackRef.current = null;
    if (s) {
      s.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    }
    setStream(null);
    setReady(false);
    setTorchSupported(false);
    setCameraSize({ width: 0, height: 0 });
    torchOnRef.current = false;
  }, []);

  const start = useCallback(
    async (opts?: { highResolution?: boolean }) => {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
        setError('Camera API not available on this device.');
        return;
      }
      await stop();
      try {
        // Native BarcodeDetector can handle 1080p efficiently; jsQR path
        // works at 720p with less bandwidth and CPU.
        const idealW = opts?.highResolution === false ? 1280 : 1920;
        const idealH = opts?.highResolution === false ? 720 : 1080;
        const constraints: MediaStreamConstraints = {
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: idealW },
            height: { ideal: idealH },
          } as MediaTrackConstraints,
          audio: false,
        };
        let s: MediaStream;
        try {
          s = await navigator.mediaDevices.getUserMedia(constraints);
        } catch {
          // Fallback: drop high-resolution constraints for older devices
          s = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
        }
        streamRef.current = s;
        setStream(s);
        setError(null);
        const track = s.getVideoTracks()[0];
        trackRef.current = track;
        try {
          const caps = track.getCapabilities?.() as MediaTrackCapabilities & {
            torch?: boolean;
          };
          setTorchSupported(Boolean(caps?.torch));
        } catch {
          setTorchSupported(false);
        }
        // Set camera size from the actual track settings
        const settings = track.getSettings();
        const w = settings.width ?? 0;
        const h = settings.height ?? 0;
        if (w && h) setCameraSize({ width: w, height: h });
        setReady(true);
      } catch (err) {
        setError(friendlyError(err));
        setReady(false);
      }
    },
    [stop],
  );

  const toggleTorch = useCallback(async () => {
    const track = trackRef.current;
    if (!track) return;
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const caps = (track as any).getCapabilities?.() as { torch?: boolean };
      const apply = (track as unknown as {
        applyConstraints: (c: MediaTrackConstraints) => Promise<void>;
      }).applyConstraints;
      if (!caps?.torch || !apply) return;
      const next = !torchOnRef.current;
      await apply({
        advanced: [{ torch: next } as unknown as MediaTrackConstraintSet],
      });
      torchOnRef.current = next;
    } catch {
      // torch toggle failed silently
    }
  }, []);

  useEffect(() => {
    return () => {
      const s = streamRef.current;
      if (s) {
        s.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = null;
      trackRef.current = null;
    };
  }, []);

  return {
    stream,
    ready,
    error,
    torchSupported,
    cameraSize,
    start,
    stop,
    toggleTorch,
  };
}