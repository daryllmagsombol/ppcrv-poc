/**
 * Callout engine for the Analytics choropleth (BARMM mode + showRates):
 * sizes hover-tooltip-style cards to their content and lays them out on a
 * fixed 12×12 grid with dashed leader lines back to each province.
 * Pure computation — the component only renders the returned layout.
 */
import { CANVAS_WIDTH, MAP_PADDING, type RenderedFeature, type Transform } from './choropleth-geometry';

/**
 * Explicit callout placement per province: a fixed 12×12 grid over the map
 * area. Each province claims one slot (`col` 1–12 left→right, `row` 1–12
 * top→bottom); unused slots simply stay empty. Deterministic.
 */
const CALLOUT_ROW_COUNT = 12;
const CALLOUT_COL_COUNT = 12;
export const CALLOUT_COLS: Record<string, { col: number; row: number; leader?: number }> = {
  'LANAO DEL SUR': { col: 9, row: 1 },
  'MAGUINDANAO DEL NORTE': { col: 9, row: 3 },
  'SPECIAL GEOGRAPHIC AREA': { col: 9, row: 5 },
  'MAGUINDANAO DEL SUR': { col: 10, row: 8 },
  'BASILAN': { col: 5, row: 7, leader: 1.6 },
  'TAWI-TAWI': { col: 2, row: 9, leader: 1.4 },
};

// Cards mirror the hover tooltip's CSS sizing (text-sm/xs, min-w-[170px],
// px-3 py-2, rounded-card), converted into canvas units at render time via
// the live container width so both tooltips read identically on screen.
const HOVER_CARD_MIN_W_PX = 170;
const HOVER_CARD_PAD_X_PX = 12;
const HOVER_CARD_H_PX = 54;

// Accurate text metrics for sizing callout cards to their content.
const OPEN_SANS = '"Open Sans", sans-serif';
let textMeasureCtx: CanvasRenderingContext2D | undefined;

/** Measured text width in CSS px; falls back to a per-char estimate. */
function measureTextPx(text: string, cssFont: string, perCharFallback: number): number {
  if (typeof document === 'undefined') return text.length * perCharFallback;
  textMeasureCtx ??= document.createElement('canvas').getContext('2d') ?? undefined;
  if (!textMeasureCtx) return text.length * perCharFallback;
  textMeasureCtx.font = cssFont;
  return textMeasureCtx.measureText(text).width;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

export interface CalloutLayout {
  name: string;
  /** Anchor dot (province label center) in canvas space. */
  ax: number;
  ay: number;
  /** Leader-line endpoint on the card border nearest the anchor. */
  ex: number;
  ey: number;
  x: number;
  y: number;
  w: number;
  h: number;
  tx: number;
  tyName: number;
  tyRate: number;
}

export interface ComputeCalloutLayoutsParams {
  barmmPaths: RenderedFeature[];
  transform: Transform;
  /** Live container width in CSS px (drives CSS-px→canvas-unit scale). */
  containerWidth: number;
  /** Province name → completion rate. */
  rates: ReadonlyMap<string, number>;
}

/** Lay out one callout card per configured province on the shared grid. */
export function computeCalloutLayouts({ barmmPaths, transform, containerWidth, rates }: ComputeCalloutLayoutsParams): CalloutLayout[] {
  const H = transform.height;
  const s = CANVAS_WIDTH / containerWidth; // canvas units per CSS px

  const cellW = (CANVAS_WIDTH - MAP_PADDING * 2) / CALLOUT_COL_COUNT;
  const cellH = (H - MAP_PADDING * 2) / CALLOUT_ROW_COUNT;

  const layouts: CalloutLayout[] = [];
  const seen = new Set<string>();
  for (const f of barmmPaths) {
    const cfg = CALLOUT_COLS[f.name];
    if (!cfg) continue;
    const slot = `${cfg.col}:${cfg.row}`;
    if (seen.has(slot)) {
      console.warn(`Callout slot ${slot} is used twice — adjust CALLOUT_COLS.`);
    }
    seen.add(slot);

    const rateStr = rates.get(f.name);
    const valueLabel = rateStr === undefined ? 'no data' : `${rateStr}%`;
    const nameW = measureTextPx(f.name, `700 14px ${OPEN_SANS}`, 8.4);
    const metricW =
      measureTextPx('Vote Completion Rate: ', `500 12px ${OPEN_SANS}`, 6.6) +
      measureTextPx(valueLabel, `700 12px ${OPEN_SANS}`, 7);
    const wCss = Math.max(HOVER_CARD_MIN_W_PX, nameW, metricW) + HOVER_CARD_PAD_X_PX * 2 + 2;
    const w = wCss * s;
    const h = HOVER_CARD_H_PX * s;

    // Center in the cell, clamped so edge columns never clip off-canvas
    // (cards are wider than one column band).
    const x = clamp(MAP_PADDING + (cfg.col - 1) * cellW + (cellW - w) / 2, MAP_PADDING, CANVAS_WIDTH - MAP_PADDING - w);
    const y = clamp(MAP_PADDING + (cfg.row - 1) * cellH + (cellH - h) / 2, MAP_PADDING, H - MAP_PADDING - h);
    // Leader endpoint: nearest point of the card rectangle to the anchor.
    const ex = clamp(f.lx, x, x + w);
    const ey = clamp(f.ly, y, y + h);

    layouts.push({
      name: f.name,
      ax: f.lx,
      ay: f.ly,
      ex,
      ey,
      x,
      y,
      w,
      h,
      tx: x + HOVER_CARD_PAD_X_PX * s,
      tyName: y + 23.5 * s,
      tyRate: y + 43 * s,
    });
  }
  return layouts;
}
