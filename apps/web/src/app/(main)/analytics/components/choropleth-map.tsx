'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { getRateColor, NO_DATA_COLOR } from '../rate-color';
import type { ProvinceStatus, RegionStatus } from '../types';
import {
  buildPaths,
  CANVAS_WIDTH,
  computeTransform,
  type GeoCollection,
  type RenderedFeature,
} from './choropleth-geometry';
import { computeCalloutLayouts, type CalloutLayout } from './choropleth-callouts';

const REGIONS_URL = '/analytics/data/ph-regions-simple.json';
const BARMM_URL = '/analytics/data/barmm-provinces.json';
const CONTEXT_URL = '/analytics/data/barmm-context.json';
const CONTEXT_MUNI_URL = '/analytics/data/barmm-context-muni.json';

// Canvas units per CSS px — keeps callout cards visually identical to the
// HTML hover tooltip regardless of viewport width.


interface HoverInfo {
  name: string;
  rate: number | null;
  x: number;
  y: number;
}

/** Fetches the boundary JSONs. Critical pair gates rendering; optional
 * Mindanao context layers degrade gracefully to null when unavailable. */
function useChoroplethGeo() {
  const [geo, setGeo] = useState<{ regions: GeoCollection; barmm: GeoCollection } | null>(null);
  const [contextGeo, setContextGeo] = useState<GeoCollection | null>(null);
  const [muniGeo, setMuniGeo] = useState<GeoCollection | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch(REGIONS_URL).then((r) => {
        if (!r.ok) throw new Error(`regions map: ${r.status}`);
        return r.json() as Promise<GeoCollection>;
      }),
      fetch(BARMM_URL).then((r) => {
        if (!r.ok) throw new Error(`BARMM map: ${r.status}`);
        return r.json() as Promise<GeoCollection>;
      }),
    ])
      .then(([regions, barmm]) => {
        if (!cancelled) setGeo({ regions, barmm });
      })
      .catch((err: Error) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadJson = (url: string) =>
      fetch(url)
        .then((r) => (r.ok ? (r.json() as Promise<GeoCollection>) : null))
        .catch(() => null);
    void Promise.all([loadJson(CONTEXT_URL), loadJson(CONTEXT_MUNI_URL)]).then(
      ([context, muni]) => {
        if (!cancelled) {
          setContextGeo(context);
          setMuniGeo(muni);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return { geo, contextGeo, muniGeo, loadError };
}

function Legend() {
  const bands = [
    { label: 'No data', color: NO_DATA_COLOR },
    { label: '0–20%', color: getRateColor(0).solid },
    { label: '21–40%', color: getRateColor(30).solid },
    { label: '41–60%', color: getRateColor(50).solid },
    { label: '61–80%', color: getRateColor(70).solid },
    { label: '81–100%', color: getRateColor(90).solid },
  ];
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
      {bands.map((b) => (
        <span key={b.label} className="flex items-center gap-1.5 text-xs font-medium text-body">
          <span className="h-2.5 w-4 rounded-sm" style={{ backgroundColor: b.color }} />
          {b.label}
        </span>
      ))}
    </div>
  );
}

export type ChoroplethMode = 'national' | 'barmm';

/**
 * Resolve the effective extent. Exported so the page can title the card
 * without duplicating the 'auto' rules.
 */
export function resolveChoroplethMode(
  mode: ChoroplethMode | 'auto' | undefined,
  regionStatuses: RegionStatus[],
): ChoroplethMode {
  if (mode && mode !== 'auto') return mode;
  if (regionStatuses.length === 0) return 'national';
  return regionStatuses.some((r) => r.name !== 'BARMM') ? 'national' : 'barmm';
}

export interface ChoroplethMapProps {
  loading: boolean;
  regionStatuses: RegionStatus[];
  provinceStatuses: ProvinceStatus[];
  /**
   * Which extent to render. 'auto' (default) shows the whole country unless
   * the dataset only reports BARMM, in which case the map fits to BARMM.
   */
  mode?: ChoroplethMode | 'auto';
  /** Permanently show each geography's completion rate on the map. */
  showRates?: boolean;
  /** Province currently selected in the geo-tree — highlighted on the map. */
  selectedProvince?: string | null;
  /** Fired when a province shape is clicked on the map. */
  onProvinceClick?: (name: string) => void;
}

// --- Render-layer components -------------------------------------------------

type HoverHandlers = Pick<
  React.SVGProps<SVGPathElement>,
  'onMouseEnter' | 'onMouseMove' | 'onMouseLeave' | 'onClick'
>;

interface GeoPathBaseProps {
  f: RenderedFeature;
  rate: number | undefined;
  hoveredName: string | null;
  isSelected: boolean;
  shadowFilterId: string;
  handlers: HoverHandlers;
}

function RegionPath({ f, rate, hoveredName, isSelected, shadowFilterId, handlers }: Readonly<GeoPathBaseProps>) {
  const isHovered = hoveredName === f.name;
  return (
    <path
      key={`region-${f.name}`}
      d={f.d}
      fill={fillColor(rate)}
      fillOpacity={isHovered ? 1 : 0.85}
      stroke="rgb(255 255 255)"
      strokeWidth={isHovered ? 2 : 1}
      filter={isHovered ? `url(#${shadowFilterId})` : undefined}
      style={{ transition: 'fill-opacity 120ms ease, stroke-width 120ms ease' }}
      {...handlers}
    />
  );
}

function BarmmPath({
  f,
  rate,
  hoveredName,
  isSelected,
  shadowFilterId,
  handlers,
  isZoomed,
}: Readonly<GeoPathBaseProps & { isZoomed: boolean }>) {
  const isHovered = hoveredName === f.name;
  return (
    <path
      key={`barmm-${f.name}`}
      d={f.d}
      fill={fillColor(rate)}
      fillOpacity={isHovered ? 1 : 0.95}
      stroke={isSelected ? 'rgb(2 132 199)' : isZoomed ? 'rgb(27 58 92)' : 'rgb(255 255 255)'}
      strokeWidth={isSelected ? 3 : getBarmmStrokeWidth(isZoomed, isHovered)}
      strokeLinejoin="round"
      paintOrder="stroke"
      filter={isHovered ? `url(#${shadowFilterId})` : undefined}
      style={{ transition: 'fill-opacity 120ms ease, stroke-width 120ms ease, stroke 120ms ease' }}
      {...handlers}
    />
  );
}

/** Muted Mindanao backdrop in BARMM mode: municipalities first, then white
 * province shapes covering them — borders show only where provinces don't. */
function ContextBackdrop({
  contextPaths,
  muniPaths,
}: Readonly<{ contextPaths: RenderedFeature[]; muniPaths: RenderedFeature[] }>) {
  return (
    <>
      {muniPaths.map((f) => (
        <path
          key={`ctxmuni-${f.name}-${f.lx.toFixed(0)}`}
          d={f.d}
          fill="rgb(255 255 255)"
          stroke="rgb(218 218 218)"
          strokeWidth={0.7}
          className="pointer-events-none"
        />
      ))}
      {contextPaths.map((f) => (
        <path
          key={`ctx-${f.name}-${f.lx.toFixed(0)}`}
          d={f.d}
          fill="rgb(255 255 255)"
          stroke="rgb(15 23 42)"
          strokeWidth={1.2}
          className="pointer-events-none"
        />
      ))}
    </>
  );
}

/** Grey province names above every shape, below callouts and tooltip. */
function ContextLabels({ contextPaths }: Readonly<{ contextPaths: RenderedFeature[] }>) {
  return (
    <>
      {contextPaths.map((f) => (
        <text
          key={`ctxlabel-${f.name}-${f.ly.toFixed(0)}`}
          x={f.lx}
          y={f.ly}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={12}
          fontWeight={600}
          fill="rgb(140 151 167)"
          className="pointer-events-none select-none"
        >
          {f.name}
        </text>
      ))}
    </>
  );
}

function NationalRateLabels({
  paths,
  rateFor,
}: Readonly<{ paths: RenderedFeature[]; rateFor: (name: string) => number | undefined }>) {
  return (
    <>
      {paths.map((f) => {
        const rate = rateFor(f.name);
        if (rate === undefined) return null;
        return (
          <text
            key={`label-${f.name}`}
            x={f.lx}
            y={f.ly}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize={30}
            fontWeight={700}
            fill="rgb(255 255 255)"
            stroke="rgb(15 23 42 / 45%)"
            strokeWidth={4}
            paintOrder="stroke"
            className="pointer-events-none select-none"
          >
            {rate}%
          </text>
        );
      })}
    </>
  );
}

function CalloutLayer({
  callouts,
  rates,
  shadowFilterId,
}: Readonly<{
  callouts: CalloutLayout[];
  rates: ReadonlyMap<string, number>;
  shadowFilterId: string;
}>) {
  return (
    <>
      {callouts.map((c) => {
        const rate = rates.get(c.name);
        const hasRate = rate !== undefined;
        return (
          <g key={`callout-${c.name}`} className="pointer-events-none select-none">
            <circle cx={c.ax} cy={c.ay} r={5} fill="rgb(2 132 199)" stroke="rgb(255 255 255)" strokeWidth={2} />
            <line x1={c.ax} y1={c.ay} x2={c.ex} y2={c.ey} stroke="rgb(100 116 139)" strokeWidth={2} strokeDasharray="6 5" />
            <rect
              x={c.x}
              y={c.y}
              width={c.w}
              height={c.h}
              rx={8}
              fill="rgb(255 255 255)"
              stroke="rgb(0 0 0 / 12%)"
              filter={`url(#${shadowFilterId})`}
            />
            <text x={c.tx} y={c.tyName} fontSize={14} fontWeight={700} fill="rgb(30 41 59)">
              {c.name}
            </text>
            <text x={c.tx} y={c.tyRate} fontSize={12} fill="rgb(100 116 139)">
              Vote Completion Rate:{' '}
              <tspan fontWeight={700} fill={hasRate ? getRateColor(rate).solid : NO_DATA_COLOR}>
                {hasRate ? `${rate}%` : 'no data'}
              </tspan>
            </text>
          </g>
        );
      })}
    </>
  );
}

function HoverTooltipCard({ hover, flipX }: Readonly<{ hover: HoverInfo; flipX: boolean }>) {
  return (
    <div
      className="pointer-events-none absolute z-10 rounded-card bg-surface px-3 py-2 shadow-card"
      style={{
        left: flipX ? hover.x - 190 : hover.x + 14,
        top: hover.y + 14,
        minWidth: 170,
      }}
    >
      <p className="text-sm font-bold text-title">{hover.name}</p>
      {hover.rate === null ? (
        <p className="mt-0.5 text-xs font-medium text-body">Vote Completion Rate: no data</p>
      ) : (
        <p className="mt-0.5 text-xs font-medium text-body">
          Vote Completion Rate:{' '}
          <span className="font-bold" style={{ color: getRateColor(hover.rate).solid }}>
            {hover.rate}%
          </span>
        </p>
      )}
    </div>
  );
}

// --- Helpers -----------------------------------------------------------------

function fillColor(rate: number | undefined): string {
  return rate === undefined ? NO_DATA_COLOR : getRateColor(rate).solid;
}

function getBarmmStrokeWidth(isZoomed: boolean, isHovered: boolean): number {
  if (!isZoomed) return isHovered ? 2.4 : 1.6;
  return isHovered ? 3.2 : 2.4;
}

// --- Main component ----------------------------------------------------------

export default function ChoroplethMap({
  loading,
  regionStatuses,
  provinceStatuses,
  mode = 'auto',
  showRates = false,
  selectedProvince = null,
  onProvinceClick,
}: Readonly<ChoroplethMapProps>) {
  const { geo, contextGeo, muniGeo, loadError } = useChoroplethGeo();
  const [hover, setHover] = useState<HoverInfo | null>(null);
  // Callback-ref + state so observation starts when the container mounts
  // (after the loading guard), not on initial effect pass.
  const [containerEl, setContainerEl] = useState<HTMLDivElement | null>(null);
  const shadowFilterId = useId();
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    if (!containerEl) return;
    const measure = () => setContainerWidth(containerEl.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(containerEl);
    return () => ro.disconnect();
  }, [containerEl]);

  const effectiveMode = resolveChoroplethMode(mode, regionStatuses);

  const visibleRegionFeatures = useMemo(() => {
    if (!geo) return null;
    if (effectiveMode === 'barmm') {
      return geo.regions.features.filter((f) => f.properties.name === 'BARMM');
    }
    return geo.regions.features;
  }, [geo, effectiveMode]);

  // View locked to the visible extent; context shapes outside are clipped.
  const transform = useMemo(() => {
    if (!geo || !visibleRegionFeatures) return null;
    return computeTransform([
      { type: 'FeatureCollection', features: visibleRegionFeatures },
      geo.barmm,
    ]);
  }, [geo, visibleRegionFeatures]);

  const regionPaths = useMemo(() => (visibleRegionFeatures && transform ? buildPaths(visibleRegionFeatures, transform) : null), [visibleRegionFeatures, transform]);
  const barmmPaths = useMemo(() => (geo && transform ? buildPaths(geo.barmm.features, transform) : null), [geo, transform]);
  const contextPaths = useMemo(() => (contextGeo && transform ? buildPaths(contextGeo.features, transform) : null), [contextGeo, transform]);
  const muniPaths = useMemo(() => (muniGeo && transform ? buildPaths(muniGeo.features, transform) : null), [muniGeo, transform]);

  const provinceRates = useMemo(
    () => new Map(provinceStatuses.map((p) => [p.name, p.completionRate])),
    [provinceStatuses],
  );

  const callouts = useMemo<CalloutLayout[] | null>(() => {
    if (effectiveMode !== 'barmm' || !transform || !barmmPaths || containerWidth === 0) return null;
    if (!showRates && !selectedProvince) return null;
    const all = computeCalloutLayouts({ barmmPaths, transform, rates: provinceRates });
    if (showRates || !selectedProvince) return all;
    return all.filter((c) => c.name === selectedProvince);
  }, [showRates, selectedProvince, effectiveMode, transform, barmmPaths, containerWidth, provinceRates]);

  if (loadError) {
    return <p className="py-8 text-center text-sm text-legend">Map boundaries unavailable ({loadError}).</p>;
  }
  // Region statuses decide BARMM vs national mode — without them the extent is
  // unknown, so never render a map (instead of defaulting to whole-country).
  if (!loading && regionStatuses.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-legend">
        No region data published yet — the map appears once results are loaded.
      </p>
    );
  }
  if (!regionPaths || !barmmPaths || !transform || loading) {
    return <p className="py-8 text-center text-sm text-legend">Loading map…</p>;
  }

  const regionRates = new Map(regionStatuses.map((r) => [r.name, r.completionRate]));
  const rateFor = (name: string): number | undefined => regionRates.get(name) ?? provinceRates.get(name);

  function handleMove(e: React.MouseEvent<SVGPathElement>, name: string, rate: number | null) {
    const rect = containerEl?.getBoundingClientRect();
    if (!rect) return;
    setHover({ name, rate, x: e.clientX - rect.left, y: e.clientY - rect.top });
  }

  function hoverHandlers(name: string, rate: number | null, onClick?: (n: string) => void): HoverHandlers {
    return {
      onMouseEnter: () => setHover((h) => ({ ...(h ?? { x: 0, y: 0 }), name, rate })),
      onMouseMove: (e) => handleMove(e, name, rate),
      onMouseLeave: () => setHover(null),
      onClick: () => onClick?.(name),
    };
  }

  const hoveredName = hover?.name ?? null;
  const viewBoxHeight = Math.ceil(transform.height);
  const isBarmmView = effectiveMode === 'barmm';
  const tooltipFlipX = hover !== null && containerEl !== null && hover.x > containerEl.clientWidth - 210;

  const isMobile = containerWidth < 768;
  const zoomW = isMobile ? CANVAS_WIDTH * 0.9 : CANVAS_WIDTH; // Shows 90% of the CANVAS Map in mobile
  const zoomX = isMobile ? (CANVAS_WIDTH - zoomW) / 2 : 0;

  return (
    <div ref={setContainerEl} className="relative">
      <svg
        viewBox={`${zoomX} 0 ${zoomW} ${viewBoxHeight}`}
        role="img"
        aria-label={
          isBarmmView
            ? 'Choropleth map of vote completion rate for BARMM provinces'
            : 'Choropleth map of vote completion rate by region'
        }
        className="w-full"
      >
        <defs>
          <filter id={shadowFilterId} x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="5" stdDeviation="7" floodColor="rgb(15 23 42)" floodOpacity="0.4" />
          </filter>
        </defs>

        {/* Water backdrop */}
        <rect x={0} y={0} width={CANVAS_WIDTH} height={viewBoxHeight} fill="rgb(228 240 248)" />

        {isBarmmView && contextPaths && muniPaths && (
          <ContextBackdrop contextPaths={contextPaths} muniPaths={muniPaths} />
        )}

        {regionPaths.map((f) => (
          <RegionPath
            key={`region-${f.name}`}
            f={f}
            rate={rateFor(f.name)}
            hoveredName={hoveredName}
            isSelected={false}
            shadowFilterId={shadowFilterId}
            handlers={hoverHandlers(f.name, rateFor(f.name) ?? null)}
          />
        ))}

        {barmmPaths.map((f) => (
          <BarmmPath
            key={`barmm-${f.name}`}
            f={f}
            rate={provinceRates.get(f.name)}
            hoveredName={hoveredName}
            isSelected={selectedProvince === f.name}
            shadowFilterId={shadowFilterId}
            handlers={hoverHandlers(f.name, provinceRates.get(f.name) ?? null, onProvinceClick)}
            isZoomed={isBarmmView}
          />
        ))}

        {isBarmmView && contextPaths && <ContextLabels contextPaths={contextPaths} />}

        {showRates && !isBarmmView && (
          <NationalRateLabels paths={[...regionPaths, ...barmmPaths]} rateFor={rateFor} />
        )}

        {callouts && (
          <CalloutLayer
            callouts={callouts}
            rates={provinceRates}
            shadowFilterId={shadowFilterId}
          />
        )}
      </svg>

      {hover && <HoverTooltipCard hover={hover} flipX={tooltipFlipX} />}

      <Legend />
    </div>
  );
}
