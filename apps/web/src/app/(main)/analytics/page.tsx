'use client';

import { Fragment, useEffect, useRef, useState } from 'react';
import { useAnalytics, cityCacheKey } from './hooks/use-analytics';
import VoteShareChart from './components/vote-share-chart';
import GeoTree from './components/geo-tree';
import ContestPicker from './components/contest-picker';
import ChoroplethMap, { resolveChoroplethMode } from './components/choropleth-map';
import { GeoSelection } from './types';
// TEMP: env-gated mock statuses exercising every choropleth color band —
// enable locally with NEXT_PUBLIC_MOCK_MAP_DATA=true in .env.local
import { MOCK_PROVINCE_STATUSES, MOCK_REGION_STATUSES, USE_MOCK_MAP_DATA } from './mock-statuses';

function getGeoHeading(sel: GeoSelection): string {
  if (sel.level === 'region' && sel.region) return sel.region;
  if (sel.level === 'province' && sel.province) return sel.province;
  if (sel.level === 'city' && sel.city) return sel.city;
  return 'National';
}

/** "Senator · National" — scope readout under section headings so users can
 * see WHY the charts just changed. */
function getScopeLabel(sel: GeoSelection, contestName: string): string {
  return `${contestName} · ${getGeoHeading(sel)}`;
}

export default function AnalyticsPage() {
  const {
    regionsLoading,
    error,
    geoSelection,
    regionStatuses,
    provincesByRegion,
    citiesByParent,
    loadingProvinces,
    loadingCities,
    ensureProvinces,
    ensureCities,
    voteShare,
    voteShareLoading,
    contests,
    selectedContest,
    selectContest,
    selectRegion,
    selectProvince,
    selectCity,
    goToNational,
  } = useAnalytics();
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

  // TEMP override so the choropleth shows every color band without live data.
  const mapRegionStatuses = USE_MOCK_MAP_DATA ? MOCK_REGION_STATUSES : regionStatuses;
  const barmmProvinces = provincesByRegion['BARMM'];
  const mapProvinceStatuses = USE_MOCK_MAP_DATA
    ? MOCK_PROVINCE_STATUSES
    : (barmmProvinces ?? []);
  const [showRates, setShowRates] = useState(false);
  const isBarmmMap = resolveChoroplethMode('auto', mapRegionStatuses) === 'barmm';

  useEffect(() => {
    void fetch('/api/last-updated')
      .then(res => (res.ok ? res.json() as Promise<{ updatedAt: string } | null> : null))
      .then(data => {
        if (data?.updatedAt) {
          setLastUpdated(new Date(data.updatedAt).toLocaleString());
        }
      })
      .catch(() => {});
  }, []);

  // Initial load guard: waits until the contest list has produced a real
  // default (selectedContest !== ''), then runs goToNational exactly once —
  // StrictMode's dev remount and hook identity churn are both absorbed by
  // the ref.
  const bootstrapped = useRef(false);
  useEffect(() => {
    if (bootstrapped.current || !selectedContest) return;
    bootstrapped.current = true;
    void goToNational();
  }, [goToNational, selectedContest]);

  // BARMM-zoom view needs province-level rates, but goToNational only loads
  // region statuses. Auto-load them once so the zoomed map colors immediately.
  useEffect(() => {
    if (!USE_MOCK_MAP_DATA && isBarmmMap && !barmmProvinces) {
      void ensureProvinces('BARMM');
    }
  }, [isBarmmMap, barmmProvinces, ensureProvinces]);

  const selectedContestName =
    contests.find(c => c.code === selectedContest)?.name || selectedContest;

  // --- Adjustable 30/70 split between Explore by Location and Vote Share ---
  const SPLIT_MIN = 20;
  const SPLIT_MAX = 70;
  const SPLIT_DEFAULT = 30;

  const explorerRef = useRef<HTMLDivElement | null>(null);
  const [splitPct, setSplitPct] = useState(SPLIT_DEFAULT);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const splitDraggingRef = useRef(false);

  function updateSplitFromPointer(clientX: number): void {
    const el = explorerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct)));
  }

  function handleSplitPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    splitDraggingRef.current = true;
    setIsDraggingSplit(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    updateSplitFromPointer(e.clientX); // jump-to-click
  }

  function handleSplitPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    if (splitDraggingRef.current) updateSplitFromPointer(e.clientX);
  }

  function handleSplitPointerEnd(e: React.PointerEvent<HTMLDivElement>): void {
    splitDraggingRef.current = false;
    setIsDraggingSplit(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  }

  function handleSplitKeyDown(e: React.KeyboardEvent<HTMLDivElement>): void {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSplitPct(p => Math.max(SPLIT_MIN, p - 2));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSplitPct(p => Math.min(SPLIT_MAX, p + 2));
    }
  }

  // Current precinct totals for the active geo scope — drives the vote-share
  // footer ("34,567 votes · 87/120 precincts reported (72%)").
  function getPrecinctCounts(): { total: number; reported: number } {
    if (geoSelection.level === 'city' && geoSelection.province) {
      const key = cityCacheKey(geoSelection.region as string, geoSelection.province);
      const cities = citiesByParent[key];
      if (cities) {
        const city = cities.find(c => c.name === geoSelection.city);
        if (city) return { total: city.totalPrecincts, reported: city.reportedPrecincts };
      }
      return { total: 0, reported: 0 };
    }
    if (geoSelection.level === 'province' && geoSelection.region) {
      const provinces = provincesByRegion[geoSelection.region];
      if (provinces) {
        const prv = provinces.find(p => p.name === geoSelection.province);
        if (prv) return { total: prv.totalPrecincts, reported: prv.reportedPrecincts };
      }
      return { total: 0, reported: 0 };
    }
    if (geoSelection.level === 'region' && geoSelection.region) {
      const reg = regionStatuses.find(r => r.name === geoSelection.region);
      if (reg) return { total: reg.totalPrecincts, reported: reg.reportedPrecincts };
      return { total: 0, reported: 0 };
    }
    // National — sum all regions
    return regionStatuses.reduce(
      (acc, r) => ({ total: acc.total + r.totalPrecincts, reported: acc.reported + r.reportedPrecincts }),
      { total: 0, reported: 0 },
    );
  }

  function formatNum(n: number): string {
    return n.toLocaleString();
  }

  // Breadcrumb path for the current selection. The LAST segment is the active
  // scope — rendered with the geo-heading style and not clickable; earlier
  // segments jump back up.
  interface GeoSegment {
    key: string;
    label: string;
    onSelect?: () => void;
  }

  function buildGeoSegments(): GeoSegment[] {
    const segments: GeoSegment[] = [
      { key: 'national', label: 'National', onSelect: () => void goToNational() },
    ];
    if (geoSelection.region) {
      const region = geoSelection.region;
      segments.push({
        key: `region-${region}`,
        label: region,
        onSelect:
          geoSelection.level === 'region'
            ? undefined
            : () => void selectRegion(region),
      });
    }
    if (geoSelection.province) {
      const region = geoSelection.region;
      const province = geoSelection.province;
      segments.push({
        key: `province-${province}`,
        label: province,
        onSelect:
          geoSelection.level === 'province'
            ? undefined
            : () => void selectProvince(region as string, province),
      });
    }
    if (geoSelection.city) {
      segments.push({
        key: `city-${geoSelection.city}`,
        label: geoSelection.city,
      });
    }
    return segments;
  }

  return (
    <main className="mx-auto w-full max-w-[1440px] px-4 pb-8 pt-10 md:px-8 lg:px-16 xl:px-32">
      {/* Title row: page title + right-aligned last-updated (desktop) */}
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <h1 className="text-[32px] font-extrabold leading-[44px] text-primary md:text-[40px] md:leading-[54px]">
          Election Analytics
        </h1>
        {lastUpdated && (
          <p className="text-[15px] font-medium text-body md:text-right md:text-base">
            Data last updated: {lastUpdated}
          </p>
        )}
      </div>

      {/* Vote Completion Map — static SVG choropleth (no tiles/zoom). Now the
           page's only map: a national "% of precincts reported" heatmap; the
           tree above owns navigation. Auto-fits to BARMM provinces when the
           dataset only reports BARMM. */}
      <div className="mt-6 rounded-card border border-border bg-surface p-4 shadow-card">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-bold text-title">
            Vote Completion Map{isBarmmMap ? ' (BARMM provinces)' : ''}
          </h2>
          <label htmlFor="show-rates-toggle" className="flex cursor-pointer select-none items-center gap-2 text-sm font-medium text-body">
            <input
              id="show-rates-toggle"
              type="checkbox"
              checked={showRates}
              onChange={(e) => setShowRates(e.target.checked)}
              className="h-4 w-4 accent-primary" />
            Show rates
          </label>
        </div>
        <ChoroplethMap
          loading={regionsLoading}
          regionStatuses={mapRegionStatuses}
          provinceStatuses={mapProvinceStatuses}
          showRates={showRates}
        />
      </div>

      {/* Unified Analytics Explorer panel: contest row → divider → 30/70
           (tree | vote share, equal heights) → divider → full-row ballot
           quality. Sections are divider-separated — no nested card borders. */}
      <section className="mt-4 rounded-card border border-border bg-surface shadow-card">
        {/* Combined breadcrumb — earlier segments jump back up; the last segment
           is the active scope and carries the geo-heading style. flex-wrap so
           long geo names wrap instead of overflowing. */}
        <nav
          aria-label="Geographic scope"
          className="mt-3 pl-4 flex flex-wrap items-baseline gap-x-2 gap-y-1"
        >
          {buildGeoSegments().map((seg, i) => (
            <Fragment key={seg.key}>
              {i > 0 && (
                <span className="text-sm text-body" aria-hidden="true">
                  /
                </span>
              )}
              {seg.onSelect ? (
                <button
                  onClick={seg.onSelect}
                  className="text-sm text-body hover:text-primary hover:underline"
                >
                  {seg.label}
                </button>
              ) : (
                <span
                  aria-current="location"
                  className="break-words text-2xl font-bold leading-[30px] text-primary"
                >
                  {seg.label}
                </span>
              )}
            </Fragment>
          ))}
        </nav>

        {error && (
          <div className="mb-4 rounded-card bg-red-50 p-3 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}
        {/* Contest row — drives both chart sections below */}
        <div className="flex flex-wrap items-center gap-3 p-4 md:p-6">
          <label
            htmlFor="analytics-contest-select"
            className="text-base font-semibold text-title"
          >
            Contest
          </label>
          <div className="min-w-[240px] flex-1 sm:max-w-md">
            <ContestPicker
              contests={contests}
              selectedContest={selectedContest}
              onSelectContest={selectContest}
            />
          </div>
        </div>

        {/* 30/70 split (draggable): tree stretches to match Vote Share;
             Vote Share keeps content-driven height. The gutter is hidden on
             mobile where the sections stack full-width. */}
        <div
          ref={explorerRef}
          style={{ '--split': `${splitPct}%` } as React.CSSProperties}
          className={`flex flex-col border-t border-divider lg:flex-row ${
            isDraggingSplit ? 'select-none' : ''
          }`}
        >
          <div className="w-full shrink-0 p-4 md:p-6 lg:w-[var(--split)]">
            <h2 className="mb-3 text-2xl font-bold text-title">Explore by Location</h2>
            <GeoTree
              regions={regionStatuses}
              provincesByRegion={provincesByRegion}
              citiesByParent={citiesByParent}
              loadingProvinces={loadingProvinces}
              loadingCities={loadingCities}
              geoSelection={geoSelection}
              onExpandRegion={(reg) => void ensureProvinces(reg)}
              onExpandProvince={(reg, prv) => void ensureCities(reg, prv)}
              onSelectRegion={(reg) => void selectRegion(reg)}
              onSelectProvince={(reg, prv) => void selectProvince(reg, prv)}
              onSelectCity={(reg, prv, city) => void selectCity(reg, prv, city)}
            />
          </div>

          {/* Drag handle: pointer-capture drag, arrow keys ±2%, double-click
               resets to 30%. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize Explore by Location panel"
            aria-valuemin={SPLIT_MIN}
            aria-valuemax={SPLIT_MAX}
            aria-valuenow={Math.round(splitPct)}
            tabIndex={0}
            title="Drag to resize · double-click to reset"
            onPointerDown={handleSplitPointerDown}
            onPointerMove={handleSplitPointerMove}
            onPointerUp={handleSplitPointerEnd}
            onPointerCancel={handleSplitPointerEnd}
            onKeyDown={handleSplitKeyDown}
            onDoubleClick={() => setSplitPct(SPLIT_DEFAULT)}
            className="group hidden w-[10px] shrink-0 cursor-col-resize touch-none items-stretch justify-center outline-none focus-visible:bg-primary/10 lg:flex"
          >
            <span
              className={`h-full w-px transition-colors group-hover:bg-primary/50 ${
                isDraggingSplit ? 'bg-primary' : 'bg-divider'
              }`}
            />
          </div>

          <div className="flex min-w-0 flex-1 flex-col border-t border-divider p-4 md:p-6 lg:border-t-0">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-2xl font-bold text-title">Vote Share</h2>
              <p className="text-sm text-body">
                {getScopeLabel(geoSelection, selectedContestName)}
              </p>
            </div>
            <VoteShareChart data={voteShare} loading={voteShareLoading} />
          </div>
        </div>

        {/* Vote source footer — anchors percentages to real numbers */}
        {voteShare && voteShare.totalVotes > 0 && (
          <div className="flex flex-wrap items-center gap-x-1.5 border-t border-divider px-4 py-3 text-sm text-body md:px-6">
            <span className="font-medium text-title">{formatNum(voteShare.totalVotes)}</span>
            <span>total votes</span>
            {(() => {
              const p = getPrecinctCounts();
              if (p.total === 0) return null;
              const rate = Number(((p.reported / p.total) * 100).toFixed(2));
              return (
                <>
                  <span aria-hidden="true" className="text-divider">·</span>
                  <span className="font-medium text-title">{formatNum(p.reported)}/{formatNum(p.total)}</span>
                  <span>precincts reported ({rate}%)</span>
                </>
              );
            })()}
          </div>
        )}
      </section>

    </main>
  );
}
