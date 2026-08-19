'use client';

import { RegionStatus, ProvinceStatus, CityStatus, GeoSelection } from '../types';

interface GeoSelectorProps {
  loading: boolean;
  geoSelection: GeoSelection;
  regionStatuses: RegionStatus[];
  provinceStatuses: ProvinceStatus[];
  cityStatuses: CityStatus[];
  onSelectRegion: (name: string) => void;
  onSelectProvince: (region: string, province: string) => void;
  onSelectCity: (region: string, province: string, city: string) => void;
}

function Spinner() {
  return (
    <div className="flex items-center gap-2">
      <svg className="h-4 w-4 animate-spin text-legend" viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
      </svg>
      <span>Loading...</span>
    </div>
  );
}

interface RateColor {
  /** Solid swatch / text color (rgb() equivalents of Tailwind built-ins). */
  solid: string;
  /** Translucent badge background (~13%, matching the old 8-digit hex alpha). */
  tinted: string;
}

function getRateColor(rate: number): RateColor {
  if (rate >= 80) return { solid: 'rgb(34 197 94)', tinted: 'rgb(34 197 94 / 0.13)' }; // green-500
  if (rate >= 50) return { solid: 'rgb(234 179 8)', tinted: 'rgb(234 179 8 / 0.13)' }; // yellow-500
  if (rate >= 20) return { solid: 'rgb(249 115 22)', tinted: 'rgb(249 115 22 / 0.13)' }; // orange-500
  return { solid: 'rgb(239 68 68)', tinted: 'rgb(239 68 68 / 0.13)' }; // red-500
}

function SelectorItem({
  name,
  completionRate,
  onClick,
}: Readonly<{
  name: string;
  completionRate: number;
  onClick: () => void;
}>) {
  const { solid, tinted } = getRateColor(completionRate);
  return (
    <button
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-card border border-border/80 px-4 py-3 text-left transition-colors hover:border-primary hover:bg-primary/5 active:bg-primary/10"
    >
      <span
        className="h-10 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: solid }}
      />
      <span className="flex-1 text-sm font-medium text-title">{name}</span>
      <span
        className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums"
        style={{
          backgroundColor: tinted,
          color: solid,
        }}
      >
        {completionRate}%
      </span>
    </button>
  );
}

function Loader() {
  return (
    <div className="py-6 text-center text-sm text-legend">
      <Spinner />
    </div>
  );
}

function Empty({ label }: Readonly<{ label: string }>) {
  return <p className="py-4 text-center text-sm text-legend">{label}</p>;
}

function SelectorList({
  loading,
  items,
  emptyLabel,
  onSelect,
}: Readonly<{
  loading: boolean;
  items: { name: string; completionRate: number }[];
  emptyLabel: string;
  onSelect: (name: string) => void;
}>) {
  if (loading) return <Loader />;
  if (items.length === 0) return <Empty label={emptyLabel} />;
  return (
    <div className="space-y-1.5">
      {items.map(r => (
        <SelectorItem
          key={r.name}
          name={r.name}
          completionRate={r.completionRate}
          onClick={() => onSelect(r.name)}
        />
      ))}
    </div>
  );
}

export default function GeoSelector(props: Readonly<GeoSelectorProps>) {
  const { loading, geoSelection, regionStatuses, provinceStatuses, cityStatuses } = props;
  const { onSelectRegion, onSelectProvince, onSelectCity } = props;

  if (geoSelection.level === 'national') {
    return (
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-body">
          Select a Region
        </h3>
        <SelectorList
          loading={loading}
          items={regionStatuses}
          emptyLabel="No regions loaded"
          onSelect={onSelectRegion}
        />
      </div>
    );
  }

  if (geoSelection.level === 'region') {
    return (
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-body">
          Select a Province / District
        </h3>
        <SelectorList
          loading={loading}
          items={provinceStatuses}
          emptyLabel="No provinces loaded"
          onSelect={name =>
            geoSelection.region && onSelectProvince(geoSelection.region, name)
          }
        />
      </div>
    );
  }

  if (geoSelection.level === 'province') {
    return (
      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-body">
          Select a City / Municipality
        </h3>
        <SelectorList
          loading={loading}
          items={cityStatuses}
          emptyLabel="No cities loaded"
          onSelect={name =>
            geoSelection.region &&
            geoSelection.province &&
            onSelectCity(geoSelection.region, geoSelection.province, name)
          }
        />
      </div>
    );
  }

  return null;
}
