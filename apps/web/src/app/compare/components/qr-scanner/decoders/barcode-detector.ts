import type { DetectedQr, Point, QrDecoder } from './types';

interface NativeBarcodeDetectorResult {
  rawValue: string;
  boundingBox: DOMRectReadOnly;
  cornerPoints: { x: number; y: number }[];
  format: string;
}

interface NativeBarcodeDetector {
  detect: (
    source: CanvasImageSource | ImageBitmap,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ...hints: any[]
  ) => Promise<NativeBarcodeDetectorResult[]>;
  getSupportedFormats?: () => Promise<string[]>;
}

type BarcodeDetectorConstructor = new (options?: { formats?: string[] }) => NativeBarcodeDetector;

function getCtor(): BarcodeDetectorConstructor | undefined {
  if (typeof globalThis.window === 'undefined') return undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (globalThis as any).BarcodeDetector as BarcodeDetectorConstructor | undefined;
}

export class BarcodeDetectorDecoder implements QrDecoder {
  readonly name = 'BarcodeDetector';
  private detector: NativeBarcodeDetector | null = null;
  private supported: boolean | null = null;

  isSupported(): boolean {
    if (this.supported !== null) return this.supported;
    if (typeof globalThis.window === 'undefined') {
      this.supported = false;
      return false;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (typeof (globalThis as any).BarcodeDetector !== 'function') {
      this.supported = false;
      return false;
    }
    try {
      // Some engines declare the symbol but throw on construction.
      // eslint-disable-next-line no-new
      new (getCtor()!)();
      this.supported = true;
      return true;
    } catch {
      this.supported = false;
      return false;
    }
  }

  /** Native BarcodeDetector handles resolution efficiently itself — no-op. */
  setTrackingMode(_tracking: boolean): void {
    // intentionally no-op
  }

  async decode(video: HTMLVideoElement): Promise<DetectedQr | null> {
    if (!this.detector) {
      const Ctor = getCtor();
      if (!Ctor) return null;
      try {
        this.detector = new Ctor({ formats: ['qr_code'] });
      } catch {
        try {
          this.detector = new Ctor();
        } catch {
          return null;
        }
      }
    }
    if (!video.videoWidth || !video.videoHeight) return null;
    try {
      const results = await this.detector.detect(video);
      if (!results || results.length === 0) return null;
      const largest = results.reduce((a, b) => {
        const aArea = a.boundingBox.width * a.boundingBox.height;
        const bArea = b.boundingBox.width * b.boundingBox.height;
        return aArea >= bArea ? a : b;
      }, results[0]);
      const pts: Point[] = largest.cornerPoints
        ? largest.cornerPoints.map((p) => ({ x: p.x, y: p.y }))
        : [
            { x: largest.boundingBox.left, y: largest.boundingBox.top },
            { x: largest.boundingBox.right, y: largest.boundingBox.top },
            { x: largest.boundingBox.right, y: largest.boundingBox.bottom },
            { x: largest.boundingBox.left, y: largest.boundingBox.bottom },
          ];
      return { text: largest.rawValue, cornerPoints: pts };
    } catch {
      return null;
    }
  }

  dispose() {
    this.detector = null;
  }
}