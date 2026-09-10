'use client';

import { useEffect, useRef, useState } from 'react';
import GeoTree from '../analytics/components/geo-tree';
import { GeoSelection, RegionStatus } from '../analytics/types';
import { RATE_COLORS, NO_DATA_COLOR } from '../analytics/rate-color';
import { useErDashboard } from './hooks/use-er-dashboard';

function formatCount(value: number): string {
  return value.toLocaleString();
}

function scopeLabel(geo: GeoSelection, regions: RegionStatus[]): React.ReactNode {
  const parts: string[] = [];
  if (geo.region) parts.push(geo.region);
  if (geo.province) parts.push(geo.province);
  if (geo.city) parts.push(geo.city);
  if (parts.length === 0) {
    if (regions.length === 1) return <span className="text-primary">{regions[0].name}</span>;
    return <span className="text-body">All Regions</span>;
  }
  return parts.map((part, i) => {
    const isLast = i === parts.length - 1;
    return (
      <span key={part}>
        {i > 0 && <span className="text-body"> / </span>}
        <span className={isLast ? 'text-primary' : 'text-body'}>{part}</span>
      </span>
    );
  });
}

function statValue(loading: boolean, value: number): string {
  return loading ? '—' : formatCount(value);
}

/** Stricter ER Dashboard rate scale: orange 1-20, yellow 21-60, lime 61-89, green 90-100. */
function getErRateColor(rate: number): string {
  if (rate >= 90) return RATE_COLORS.green;
  if (rate >= 61) return RATE_COLORS.lime;
  if (rate >= 21) return RATE_COLORS.yellow;
  if (rate >= 1)  return RATE_COLORS.orange;
  return NO_DATA_COLOR;
}

function ratePercent(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Math.round((numerator / denominator) * 10000) / 100;
}

interface StatCardProps {
  value: number;
  label: string;
  loading: boolean;
  rate?: number;
}

function StatCard({ value, label, loading, rate }: Readonly<StatCardProps>) {
  const showRate = rate != null && !loading;
  const rateColor = showRate && rate != null ? getErRateColor(rate) : undefined;
  return (
    <div className="flex flex-col items-center justify-center rounded-card bg-statBg px-4 py-8 md:py-10">
      <p
        className={`text-4xl font-extrabold leading-tight md:text-5xl ${rateColor ? '' : 'text-primary'}`}
        style={rateColor ? { color: rateColor } : undefined}
      >
        {statValue(loading, value)}
      </p>
      {showRate && (
        <p className="mt-1 text-sm font-semibold" style={{ color: rateColor }}>
          {rate?.toFixed(2)}%
        </p>
      )}
      <p className="mt-2 max-w-[220px] text-center text-xs text-body md:text-sm">{label}</p>
    </div>
  );
}

const LEGEND_BANDS = [
  { label: '90–100%', color: RATE_COLORS.green },
  { label: '61–89%', color: RATE_COLORS.lime },
  { label: '21–60%', color: RATE_COLORS.yellow },
  { label: '1–20%', color: RATE_COLORS.orange },
  { label: '0%', color: NO_DATA_COLOR },
];

function ColorLegend() {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-body">
      {LEGEND_BANDS.map(b => (
        <span key={b.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: b.color }} />
          {b.label}
        </span>
      ))}
    </div>
  );
}

export default function ErDashboardPage() {
  const {
    error,
    geoSelection,
    regionStatuses,
    provincesByRegion,
    citiesByParent,
    loadingProvinces,
    loadingCities,
    ensureProvinces,
    ensureCities,
    stats,
    statsLoading,
    selectRegion,
    selectProvince,
    selectCity,
    goToNational,
  } = useErDashboard();

  const [lastUpdated, setLastUpdated] = useState<string | null>(null);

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

  const bootstrapped = useRef(false);
  useEffect(() => {
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    void goToNational();
  }, [goToNational]);

  const electronicRate = ratePercent(stats.electronicPrecincts, stats.totalPrecincts);
  const scannedRate = ratePercent(stats.completeScannedPrecincts, stats.totalPrecincts);

  return (
    <main className="mx-auto w-full p-4 sm:px-6 md:px-8 lg:px-12 xl:px-16 2xl:px-24">
      <header className="mb-2 flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
        <h1 className="text-[32px] font-extrabold leading-tight text-primary md:text-[40px] md:leading-[54px]">
          ER Dashboard
        </h1>
        {lastUpdated && (
          <p className="text-xs font-medium text-body md:text-base">
            Data last updated: {lastUpdated}
          </p>
        )}
      </header>

      {error && (
        <p role="alert" className="mb-3 rounded-card border border-border bg-surface px-4 py-2 text-sm text-alert">
          {error}
        </p>
      )}

      <section className="rounded-card border border-border bg-surface shadow-card">
        <div className="flex flex-row gap-4 px-4 pt-4 md:px-6 md:pt-6">
          <h2 className="text-2xl font-bold text-title">Explore by Location</h2>
          <p className="text-lg font-bold">
            {scopeLabel(geoSelection, regionStatuses)}
          </p>
        </div>

        <div className="flex flex-col gap-4 p-4 md:p-6 lg:flex-row">
          <div className="lg:w-[30%] lg:shrink-0">
            <div className="h-full rounded-card border border-border bg-surface p-4 shadow-card">
              <p className="text-sm font-semibold text-title">
                Select a province to view the precinct
              </p>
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
          </div>

          <div className="min-w-0 flex-1 lg:w-[70%]">
            <div className="h-full rounded-card border border-border bg-surface p-4 shadow-card">
              <h3 className="mb-3 text-base font-semibold text-title md:text-lg">
                Number of Precincts
              </h3>
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <StatCard
                    value={stats.electronicPrecincts}
                    label="No. of Precincts with Electronic Data"
                    loading={statsLoading}
                    rate={stats.totalPrecincts > 0 ? electronicRate : undefined}
                  />
                  <StatCard
                    value={stats.completeScannedPrecincts}
                    label="No. of Precincts with Complete Scanned data"
                    loading={statsLoading}
                    rate={stats.totalPrecincts > 0 ? scannedRate : undefined}
                  />
                </div>
                <StatCard
                  value={stats.totalPrecincts}
                  label="Number of Total Precincts"
                  loading={statsLoading}
                />
              </div>
              <ColorLegend />
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
