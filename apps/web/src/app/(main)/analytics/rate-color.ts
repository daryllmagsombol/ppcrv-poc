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

const SCALE: { min: number; color: RateColor }[] = [
  { min: 81, color: { solid: 'rgb(34 197 94)', tinted: 'rgb(34 197 94 / 0.13)' } }, // green-500
  { min: 61, color: { solid: 'rgb(132 204 22)', tinted: 'rgb(132 204 22 / 0.13)' } }, // lime-500
  { min: 41, color: { solid: 'rgb(234 179 8)', tinted: 'rgb(234 179 8 / 0.13)' } }, // yellow-500
  { min: 21, color: { solid: 'rgb(249 115 22)', tinted: 'rgb(249 115 22 / 0.13)' } }, // orange-500
];

/** Gray for geographies with no reported data (analytics design spec). */
export const NO_DATA_COLOR = 'rgb(107 114 128)';

export function getRateColor(rate: number): RateColor {
  for (const step of SCALE) {
    if (rate >= step.min) return step.color;
  }
  return { solid: 'rgb(239 68 68)', tinted: 'rgb(239 68 68 / 0.13)' }; // red-500
}
