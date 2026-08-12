'use client';

import { useEffect, useRef } from 'react';
import type { Point } from './decoders/types';
import { computeCoverTransform, mapPointVideoToView, type Size } from './geometry';
import type { OverlayState } from './state-machine';

export interface QrOverlayProps {
  state: OverlayState;
  /** Live corner points (mutable ref) updated every decode frame. */
  pointsRef: React.RefObject<Point[] | null>;
  cameraSize: Size;
  viewSize: Size;
}

export function QrOverlay({ state, pointsRef, cameraSize, viewSize }: QrOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Mirror props into refs so a single rAF loop can read fresh values without
  // re-creating the loop on every render.
  const stateRef = useRef<OverlayState>(state);
  stateRef.current = state;
  const cameraSizeRef = useRef<Size>(cameraSize);
  cameraSizeRef.current = cameraSize;
  const viewSizeRef = useRef<Size>(viewSize);
  viewSizeRef.current = viewSize;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let phase = 0;
    let lastState: OverlayState | null = null;
    // Cached DPR + canvas size — recomputed only when container resizes
    let dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    let cw = 0;
    let ch = 0;
    // Cached search-line gradient (only Y depends on phase — recompute lazily)
    let searchGradient: CanvasGradient | null = null;
    let searchGradientY = -1;
    // Signature for skipping redundant redraws when state + points unchanged
    let lastSignature = '';

    const resize = () => {
      dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
      const vs = viewSizeRef.current;
      cw = Math.max(1, Math.floor(vs.width * dpr));
      ch = Math.max(1, Math.floor(vs.height * dpr));
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      // Invalidate cached gradient on resize
      searchGradient = null;
      searchGradientY = -1;
    };

    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    /** Returns true if the overlay needs a redraw this frame. */
    const needsRedraw = (s: OverlayState, points: Point[] | null): boolean => {
      // Animated states always redraw
      if (s === 'searching' || s === 'reacquire') return true;
      // acquiring: redraw while the 100ms transition is pending (driven by
      // parent state changes via React, so we redraw when state changes —
      // handled by signature comparison below).
      // tracking: redraw only if state or corner points changed
      let sig = s;
      if (points && points.length === 4) {
        // Round to 1px to ignore sub-pixel jitter
        sig += `|${Math.round(points[0].x)},${Math.round(points[0].y)},${Math.round(points[1].x)},${Math.round(points[1].y)},${Math.round(points[2].x)},${Math.round(points[2].y)},${Math.round(points[3].x)},${Math.round(points[3].y)}`;
      }
      if (sig !== lastSignature) {
        lastSignature = sig;
        return true;
      }
      return false;
    };

    const frame = () => {
      raf = requestAnimationFrame(frame);

      const s = stateRef.current;
      const points = pointsRef.current;

      // Always re-check sizing (cheap if unchanged)
      const vs = viewSizeRef.current;
      const targetCw = Math.max(1, Math.floor(vs.width * dpr));
      const targetCh = Math.max(1, Math.floor(vs.height * dpr));
      if (targetCw !== cw || targetCh !== ch) {
        cw = targetCw;
        ch = targetCh;
        canvas.width = cw;
        canvas.height = ch;
        searchGradient = null;
        searchGradientY = -1;
      }

      if (s === 'idle') {
        if (lastState !== 'idle') {
          ctx.clearRect(0, 0, cw, ch);
          lastState = 'idle';
          lastSignature = '';
        }
        return;
      }

      if (!needsRedraw(s, points)) return;

      ctx.clearRect(0, 0, cw, ch);
      const w = cw;
      const h = ch;

      if (s !== lastState) lastState = s;

      if (s === 'tracking' && points && points.length === 4) {
        drawTrackingQuad(ctx, points, cameraSizeRef.current, vs, dpr);
        return;
      }

      if (s === 'acquiring' && points && points.length === 4) {
        drawAcquiringQuad(ctx, points, cameraSizeRef.current, vs, dpr);
        return;
      }

      if (s === 'reacquire') {
        drawReacquireHint(ctx, w, h, dpr);
        phase += 1;
        return;
      }

      // searching
      drawSearchingReticle(ctx, w, h, phase, () => {
        const t = (phase % 120) / 120;
        const half = Math.min(w, h) / 2 - Math.min(w, h) * 0.08;
        const cy = h / 2;
        const y = cy - half + t * half * 2;
        if (searchGradient === null || Math.abs(y - searchGradientY) > 0.5) {
          const grad = ctx.createLinearGradient(0, y - 4, 0, y + 4);
          grad.addColorStop(0, 'rgba(239, 68, 68, 0.0)');
          grad.addColorStop(0.5, 'rgba(239, 68, 68, 0.45)');
          grad.addColorStop(1, 'rgba(239, 68, 68, 0.0)');
          searchGradient = grad;
          searchGradientY = y;
        }
        return { y, grad: searchGradient, half, cx: w / 2 };
      });
      phase += 1;
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    />
  );
}

function projectQuad(
  cornerPoints: Point[],
  cameraSize: Size,
  viewSize: Size,
  dpr: number,
): { x: number; y: number }[] {
  const t = computeCoverTransform(cameraSize, viewSize);
  return cornerPoints.map((p) => {
    const v = mapPointVideoToView(p, t);
    return { x: v.x * dpr, y: v.y * dpr };
  });
}

function drawTrackingQuad(
  ctx: CanvasRenderingContext2D,
  cornerPoints: Point[],
  cameraSize: Size,
  viewSize: Size,
  dpr: number,
) {
  const pts = projectQuad(cornerPoints, cameraSize, viewSize, dpr);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(34, 197, 94, 0.18)';
  ctx.fill();
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = 'rgb(34 197 94)'; // green-500
  ctx.stroke();
  // Corner brackets (constant style — no pulse)
  const bracket = 14 * dpr;
  ctx.strokeStyle = 'rgb(22 163 74)'; // green-600
  ctx.lineWidth = 4 * dpr;
  pts.forEach((p, i) => {
    const next = pts[(i + 1) % pts.length];
    const prev = pts[(i + pts.length - 1) % pts.length];
    const nLen = Math.hypot(next.x - p.x, next.y - p.y) || 1;
    const pLen = Math.hypot(prev.x - p.x, prev.y - p.y) || 1;
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(
      p.x + ((next.x - p.x) / nLen) * bracket,
      p.y + ((next.y - p.y) / nLen) * bracket,
    );
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
    ctx.lineTo(
      p.x + ((prev.x - p.x) / pLen) * bracket,
      p.y + ((prev.y - p.y) / pLen) * bracket,
    );
    ctx.stroke();
  });
}

function drawAcquiringQuad(
  ctx: CanvasRenderingContext2D,
  cornerPoints: Point[],
  cameraSize: Size,
  viewSize: Size,
  dpr: number,
) {
  const pts = projectQuad(cornerPoints, cameraSize, viewSize, dpr);
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.closePath();
  ctx.fillStyle = 'rgba(234, 179, 8, 0.25)';
  ctx.fill();
  ctx.lineWidth = 3 * dpr;
  ctx.strokeStyle = 'rgb(234 179 8)'; // yellow-500
  ctx.stroke();
}

function drawReacquireHint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dpr: number,
) {
  // Faded red tint over the whole frame
  ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
  ctx.fillRect(0, 0, w, h);

  // Static (non-animated) dashed inner border
  const inset = Math.min(w, h) * 0.08;
  const cx = w / 2;
  const cy = h / 2;
  const half = Math.min(w, h) / 2 - inset;
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.55)';
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.beginPath();
  ctx.rect(cx - half, cy - half, half * 2, half * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Center crosshair
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.5)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.moveTo(cx, cy - 12);
  ctx.lineTo(cx, cy + 12);
  ctx.stroke();

  // Text hint at top
  const fontSize = 14 * dpr;
  ctx.font = `${fontSize}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.shadowColor = 'rgba(0,0,0,0.8)';
  ctx.shadowBlur = 4;
  const label = 'Re-aim at the QR code';
  ctx.fillText(label, cx, cy - half - fontSize);
  ctx.shadowBlur = 0;
}

function drawSearchingReticle(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  phase: number,
  getScanLine: () => { y: number; grad: CanvasGradient; half: number; cx: number },
) {
  const inset = Math.min(w, h) * 0.08;
  const cx = w / 2;
  const cy = h / 2;
  const half = Math.min(w, h) / 2 - inset;

  // Inner border
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.rect(cx - half, cy - half, half * 2, half * 2);
  ctx.stroke();

  // Corner brackets
  const bracket = Math.min(half * 0.25, 24);
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.95)';
  ctx.lineWidth = 3;
  const corners = [
    { x: cx - half, y: cy - half, dx: 1, dy: 1 },
    { x: cx + half, y: cy - half, dx: -1, dy: 1 },
    { x: cx + half, y: cy + half, dx: -1, dy: -1 },
    { x: cx - half, y: cy + half, dx: 1, dy: -1 },
  ];
  corners.forEach((c) => {
    ctx.beginPath();
    ctx.moveTo(c.x + c.dx * bracket, c.y);
    ctx.lineTo(c.x, c.y);
    ctx.lineTo(c.x, c.y + c.dy * bracket);
    ctx.stroke();
  });

  // Center crosshair
  ctx.strokeStyle = 'rgba(239, 68, 68, 0.6)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(cx - 12, cy);
  ctx.lineTo(cx + 12, cy);
  ctx.moveTo(cx, cy - 12);
  ctx.lineTo(cx, cy + 12);
  ctx.stroke();

  // Animated scan line — gradient cached across frames
  const { y, grad, half: slHalf, cx: slCx } = getScanLine();
  ctx.fillStyle = grad;
  ctx.fillRect(slCx - slHalf, y - 2, slHalf * 2, 4);
}