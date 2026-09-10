/**
 * Shared completion-rate color scale (§ analytics map + selector lists).
 * Five bands matching the Figma choropleth spec:
 *   green ≥81 · yellow-green ≥61 · yellow ≥41 · orange ≥21 · red <21
 */
export interface RateColor {
  /** Solid swatch / text / fill color. */
  solid: string;
  /** Translucent badge background (~13% alpha). */
  tinted: string;
}

/** Band palette shared by the analytics scale and stricter ER Dashboard scale. */
export const RATE_COLORS = {
  green: 'rgb(34 197 94)', // green-500
  lime: 'rgb(132 204 22)', // lime-500
  yellow: 'rgb(234 179 8)', // yellow-500
  orange: 'rgb(249 115 22)', // orange-500
  red: 'rgb(239 68 68)', // red-500
} as const;

const SCALE: { min: number; color: RateColor }[] = [
  { min: 81, color: { solid: RATE_COLORS.green, tinted: 'rgb(34 197 94 / 0.13)' } },
  { min: 61, color: { solid: RATE_COLORS.lime, tinted: 'rgb(132 204 22 / 0.13)' } },
  { min: 41, color: { solid: RATE_COLORS.yellow, tinted: 'rgb(234 179 8 / 0.13)' } },
  { min: 21, color: { solid: RATE_COLORS.orange, tinted: 'rgb(249 115 22 / 0.13)' } },
];

/** Gray for geographies with no reported data (analytics design spec). */
export const NO_DATA_COLOR = 'rgb(107 114 128)';

export function getRateColor(rate: number): RateColor {
  for (const step of SCALE) {
    if (rate >= step.min) return step.color;
  }
  return { solid: RATE_COLORS.red, tinted: 'rgb(239 68 68 / 0.13)' };
}
