import jsQR from 'jsqr';
import type { DetectedQr, Point, QrDecoder } from './types';

const SEARCH_WIDTH = 1280;
const TRACK_WIDTH = 800;

interface QrLocation {
  topLeftCorner: { x: number; y: number };
  topRightCorner: { x: number; y: number };
  bottomRightCorner: { x: number; y: number };
  bottomLeftCorner: { x: number; y: number };
}

export class JsQrDecoder implements QrDecoder {
  readonly name = 'jsQR';
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private tracking = false;
  private maxDecodeWidth = SEARCH_WIDTH;

  isSupported(): boolean {
    return typeof document !== 'undefined' && typeof document.createElement === 'function';
  }

  setTrackingMode(tracking: boolean): void {
    this.tracking = tracking;
    this.maxDecodeWidth = tracking ? TRACK_WIDTH : SEARCH_WIDTH;
  }

  async decode(video: HTMLVideoElement): Promise<DetectedQr | null> {
    if (!video.videoWidth || !video.videoHeight) return null;
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
      if (!this.ctx) return null;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = vw > this.maxDecodeWidth ? this.maxDecodeWidth / vw : 1;
    const cw = Math.max(1, Math.floor(vw * scale));
    const ch = Math.max(1, Math.floor(vh * scale));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    try {
      this.ctx!.drawImage(video, 0, 0, cw, ch);
    } catch {
      return null;
    }
    let imageData: ImageData;
    try {
      imageData = this.ctx!.getImageData(0, 0, cw, ch);
    } catch {
      return null;
    }
    const result = jsQR(imageData.data, cw, ch, { inversionAttempts: 'dontInvert' });
    if (!result || !result.data) return null;
    const loc = result.location as QrLocation;
    const invScale = 1 / scale;
    const map = (p: { x: number; y: number }): Point => ({
      x: p.x * invScale,
      y: p.y * invScale,
    });
    const cornerPoints: Point[] = [
      map(loc.topLeftCorner),
      map(loc.topRightCorner),
      map(loc.bottomRightCorner),
      map(loc.bottomLeftCorner),
    ];
    return { text: result.data, cornerPoints };
  }

  dispose() {
    this.canvas = null;
    this.ctx = null;
    this.tracking = false;
    this.maxDecodeWidth = SEARCH_WIDTH;
  }
}