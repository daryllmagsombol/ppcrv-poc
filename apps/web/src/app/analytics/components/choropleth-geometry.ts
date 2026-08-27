/**
 * Geo layer for the Analytics choropleth: Mercator projection, shared
 * view-transform fitting, and SVG path building. Pure math — no React, no DOM.
 */

// Canvas-space width used for the Mercator projection; height derives from
// the bounding box aspect ratio so the archipelago keeps its true proportions.
export const CANVAS_WIDTH = 1000;
// Breathing room (canvas units) on every side so land never touches the
// map edges — reads as a slight zoom-out over the water backdrop.
export const MAP_PADDING = 48;

export type Ring = [number, number][];
export type Polygon = Ring[];
export type MultiPoly = Polygon[];

export interface GeoFeature {
  type: 'Feature';
  properties: { name: string };
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: number[][][] | number[][][][] };
}

export interface GeoCollection {
  type: 'FeatureCollection';
  features: GeoFeature[];
}

export interface RenderedFeature {
  name: string;
  d: string;
  /** Label anchor (canvas space) — center of the largest polygon ring. */
  lx: number;
  ly: number;
}

export interface Transform {
  scale: number;
  minX: number;
  minY: number;
  /** Canvas-space offset of the projected bbox origin (the padding). */
  originX: number;
  originY: number;
  height: number;
}

/** Web-Mercator projection into unit space (~0..1 on both axes). */
function mercator(lng: number, lat: number): [number, number] {
  const x = (lng + 180) / 360;
  const rad = (lat * Math.PI) / 180;
  const sin = Math.min(Math.max(Math.sin(rad), -1), 1);
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
  return [x, y];
}

/** Shared Mercator fit so every layer lands in the same canvas space. */
export function computeTransform(collections: GeoCollection[]): Transform {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const visit = (ring: Ring) => {
    ring.forEach(([lng, lat]) => {
      const [x, y] = mercator(lng, lat);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    });
  };

  const forEachPolygon = (f: GeoFeature, fn: (poly: Polygon) => void) => {
    const polys: MultiPoly = f.geometry.type === 'Polygon' ? [f.geometry.coordinates as Polygon] : (f.geometry.coordinates as MultiPoly);
    polys.forEach(fn);
  };

  collections.forEach((c) => c.features.forEach((f) => forEachPolygon(f, (poly) => poly.forEach(visit))));

  const bbW = maxX - minX || 1;
  const bbH = maxY - minY || 1;
  // Fit inside the padded area, not the full canvas.
  const scale = (CANVAS_WIDTH - MAP_PADDING * 2) / bbW;
  return {
    scale,
    minX,
    minY,
    originX: MAP_PADDING,
    originY: MAP_PADDING,
    height: bbH * scale + MAP_PADDING * 2,
  };
}

function polygonsOf(f: GeoFeature): MultiPoly {
  return f.geometry.type === 'Polygon'
    ? [f.geometry.coordinates as Polygon]
    : (f.geometry.coordinates as MultiPoly);
}

function toPath(poly: Polygon, t: Transform): string {
  return (
    poly
      .map((ring) => {
        const pts = ring
          .map(([lng, lat]) => {
            const [px, py] = mercator(lng, lat);
            return `${((px - t.minX) * t.scale + t.originX).toFixed(1)},${((py - t.minY) * t.scale + t.originY).toFixed(1)}`;
          })
          .join('L');
        return `M${pts}Z`;
      })
      .join('')
  );
}

/**
 * Label anchor: center of the projected bounding box of the largest outer
 * ring (most vertices ≈ biggest landmass), so scattered-island provinces
 * (Tawi-Tawi, Basilan) label their main island instead of the archipelago
 * midpoint.
 */
function largestRingCenter(f: GeoFeature, t: Transform): [number, number] {
  let best: Ring | null = null;
  for (const poly of polygonsOf(f)) {
    if (best === null || poly[0].length > best.length) best = poly[0];
  }
  if (best === null) {
    return [CANVAS_WIDTH / 2, t.originY];
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lng, lat] of best) {
    const [x, y] = mercator(lng, lat);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const px = ((minX + maxX) / 2 - t.minX) * t.scale + t.originX;
  const py = ((minY + maxY) / 2 - t.minY) * t.scale + t.originY;
  return [px, py];
}

/** Project features with the shared transform and emit SVG path strings. */
export function buildPaths(features: GeoFeature[], t: Transform): RenderedFeature[] {
  return features.map((f) => {
    // evenodd lets inner rings render as holes (lakes/islets).
    const d = polygonsOf(f).map((poly) => toPath(poly, t)).join('');
    const [lx, ly] = largestRingCenter(f, t);
    return { name: f.properties.name, d, lx, ly };
  });
}
