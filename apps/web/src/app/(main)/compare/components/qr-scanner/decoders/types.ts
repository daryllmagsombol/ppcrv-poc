export interface Point {
  x: number;
  y: number;
}

export interface DetectedQr {
  text: string;
  cornerPoints: Point[];
}

export interface QrDecoder {
  readonly name: string;
  isSupported(): boolean | Promise<boolean>;
  decode(video: HTMLVideoElement): Promise<DetectedQr | null>;
  /** Hint to the decoder that a QR has been acquired and is being tracked.
   * Decoders may use this to lower decode resolution / cost while tracking.
   * No-op for decoders that don't support adaptive behavior. */
  setTrackingMode?(tracking: boolean): void;
  dispose?(): void;
}