'use client';

import { useEffect, useState } from 'react';
import { CityStatus, GeoSelection, ProvinceStatus, RegionStatus } from '../types';

interface RegionSelectRowProps {
  geoSelection: GeoSelection;
  regionStatuses: RegionStatus[];
  provinceStatuses: ProvinceStatus[];
  cityStatuses: CityStatus[];
  onSelectRegion: (name: string) => void;
  onSelectProvince: (region: string, province: string) => void;
  onSelectCity: (region: string, province: string, city: string) => void;
}

interface SelectOption {
  name: string;
  completionRate: number;
}

function getOptions(
  level: GeoSelection['level'],
  regions: RegionStatus[],
  provinces: ProvinceStatus[],
  cities: CityStatus[],
): SelectOption[] {
  if (level === 'region') return provinces;
  if (level === 'province') return cities;
  return regions;
}

function getLabel(level: GeoSelection['level']): string {
  if (level === 'region') return 'Select a province';
  if (level === 'province') return 'Select a city';
  return 'Select a region';
}

export default function RegionSelectRow(props: Readonly<RegionSelectRowProps>) {
  const { geoSelection, regionStatuses, provinceStatuses, cityStatuses } = props;
  const { onSelectRegion, onSelectProvince, onSelectCity } = props;
  const level = geoSelection.level;
  const options = getOptions(level, regionStatuses, provinceStatuses, cityStatuses);
  const [pending, setPending] = useState('');
  const selectedOption = options.find(o => o.name === pending);

  // Reset the pending pick whenever the geography context changes so the
  // dropdown always starts fresh for the current drill-down level.
  useEffect(() => {
    setPending('');
  }, [geoSelection]);

  // At city level there is nothing further to drill into — the list below
  // already covers it, so this row is hidden.
  if (level === 'city') return null;

  function handleView() {
    if (!pending) return;
    if (level === 'national') {
      onSelectRegion(pending);
      return;
    }
    if (level === 'region' && geoSelection.region) {
      onSelectProvince(geoSelection.region, pending);
      return;
    }
    if (level === 'province' && geoSelection.region && geoSelection.province) {
      onSelectCity(geoSelection.region, geoSelection.province, pending);
    }
  }

  return (
    <div className="space-y-2 ">
      <label htmlFor="region-select" className="block text-base font-semibold text-title">
        {getLabel(level)}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        {/* Select grows to fill the parent container; the View button stays beside it */}
        <div className="relative min-w-0 flex-1">
          <select
            id="region-select"
            value={pending}
            onChange={e => setPending(e.target.value)}
            className="h-10 w-full appearance-none rounded-input border-[0.5px] border-border bg-surface pl-3 pr-16 text-sm font-medium text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
          >
            <option value="">Select…</option>
            {options.map(o => (
              <option key={o.name} value={o.name}>
                {o.name}
              </option>
            ))}
          </select>
          <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center gap-1.5">
            {selectedOption && (
              <span className="rounded-full bg-successBg px-2 py-0.5 text-[10px] font-semibold text-successText">
                ({selectedOption.completionRate}%)
              </span>
            )}
            <svg className="h-4 w-4 text-body" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M6 9l6 6 6-6"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </div>
        <button
          type="button"
          onClick={handleView}
          disabled={!pending}
          className="h-10 w-[69px] rounded-card bg-primary text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          View
        </button>
      </div>
    </div>
  );
}
