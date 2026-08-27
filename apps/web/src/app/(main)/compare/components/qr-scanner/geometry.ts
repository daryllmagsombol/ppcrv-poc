import type { Point } from './decoders/types';

export interface Size {
  width: number;
  height: number;
}

export interface CoverTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
}

export function computeCoverTransform(
  videoSize: Size,
  viewSize: Size,
): CoverTransform {
  if (!videoSize.width || !videoSize.height || !viewSize.width || !viewSize.height) {
    return { scale: 1, offsetX: 0, offsetY: 0 };
  }
  const scale = Math.max(
    viewSize.width / videoSize.width,
    viewSize.height / videoSize.height,
  );
  const scaledW = videoSize.width * scale;
  const scaledH = videoSize.height * scale;
  return {
    scale,
    offsetX: (scaledW - viewSize.width) / 2,
    offsetY: (scaledH - viewSize.height) / 2,
  };
}

export function mapPointVideoToView(
  point: Point,
  t: CoverTransform,
): Point {
  return {
    x: point.x * t.scale - t.offsetX,
    y: point.y * t.scale - t.offsetY,
  };
}