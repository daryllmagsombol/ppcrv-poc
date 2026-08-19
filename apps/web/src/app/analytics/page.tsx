'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useAnalytics } from './hooks/use-analytics';
import VoteShareChart from './components/vote-share-chart';
import UndervotePanel from './components/undervote-panel';
import GeoSelector from './components/geo-selector';
import ContestPicker from './components/contest-picker';
import RegionSelectRow from './components/region-select-row';
import { GeoSelection } from './types';

const MapView = dynamic(() => import('./components/map-view'), { ssr: false });

function getGeoHeading(sel: GeoSelection): string {
  if (sel.level === 'region' && sel.region) return sel.region;
  if (sel.level === 'province' && sel.province) return sel.province;
  if (sel.level === 'city' && sel.city) return sel.city;
  return 'National';
}

function getLoadedCountLabel(
  sel: GeoSelection,
  regions: number,
  provinces: number,
  cities: number,
): string {
  let count = regions;
  let noun = 'region';
  if (sel.level === 'region') {
    count = provinces;
    noun = 'province';
  }
  if (sel.level === 'province' || sel.level === 'city') {
    count = cities;
    noun = 'city';
  }
  const pluralNoun = noun + 's';
  return `${count} ${count === 1 ? noun : pluralNoun} loaded`;
}

export default function AnalyticsPage() {
  const {
    geoLoading, chartLoading, error, geoSelection,
    regionStatuses, provinceStatuses, cityStatuses,
    voteShare, undervotes,
    contests, selectedContest, setContest,
    selectRegion, selectProvince, selectCity, goToNational,
  } = useAnalytics();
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

  useEffect(() => {
    void goToNational();
  }, [goToNational]);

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

      {/* Current geo level heading */}
      <h2 className="mt-2 break-words text-2xl font-bold text-primary">
        {getGeoHeading(geoSelection)}
      </h2>

      {/* Breadcrumb — flex-wrap so long geo names wrap instead of overflowing */}
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-2 text-sm text-body">
        <button onClick={goToNational} className="hover:text-primary hover:underline">
          National
        </button>
        {geoSelection.region && (
          <>
            <span>/</span>
            <span className="font-medium text-title">{geoSelection.region}</span>
          </>
        )}
        {geoSelection.province && (
          <>
            <span>/</span>
            <span className="font-medium text-title">{geoSelection.province}</span>
          </>
        )}
        {geoSelection.city && (
          <>
            <span>/</span>
            <span className="font-medium text-title">{geoSelection.city}</span>
          </>
        )}
      </div>

      {error && (
        <div className="mb-4 rounded-card bg-red-50 p-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Two-column layout: Map View (left) / Vote Share (right).
           items-start keeps each card sized to its own content. */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        {/* Map View card — map + regions loaded + region select row + list */}
        <div className="rounded-card bg-surface p-4 shadow-card">
          <h2 className="mb-3 text-2xl font-bold text-title">Map View</h2>
          <MapView
            loading={geoLoading}
            geoSelection={geoSelection}
            regionStatuses={regionStatuses}
            provinceStatuses={provinceStatuses}
            cityStatuses={cityStatuses}
            onSelectRegion={selectRegion}
            onSelectProvince={(reg, prv) => selectProvince(reg, prv)}
            onSelectCity={(reg, prv, city) => selectCity(reg, prv, city)}
            onBack={goToNational}
          />
          <p className="mt-3 text-sm font-medium text-soft">
            {getLoadedCountLabel(
              geoSelection,
              regionStatuses.length,
              provinceStatuses.length,
              cityStatuses.length,
            )}
          </p>

          <hr className="my-4 border-divider" />

          <RegionSelectRow
            geoSelection={geoSelection}
            regionStatuses={regionStatuses}
            provinceStatuses={provinceStatuses}
            cityStatuses={cityStatuses}
            onSelectRegion={selectRegion}
            onSelectProvince={(reg, prv) => selectProvince(reg, prv)}
            onSelectCity={(reg, prv, city) => selectCity(reg, prv, city)}
          />

          {/* Touch-friendly geography list */}
          <div className="mt-4">
            <GeoSelector
              loading={geoLoading}
              geoSelection={geoSelection}
              regionStatuses={regionStatuses}
              provinceStatuses={provinceStatuses}
              cityStatuses={cityStatuses}
              onSelectRegion={selectRegion}
              onSelectProvince={(reg, prv) => selectProvince(reg, prv)}
              onSelectCity={(reg, prv, city) => selectCity(reg, prv, city)}
            />
          </div>
        </div>

        {/* Vote Share card */}
        <div className="rounded-card bg-surface p-4 shadow-card">
          <h2 className="mb-3 text-2xl font-bold text-title">Vote Share</h2>
          <div className="mb-4">
            <ContestPicker
              contests={contests}
              selectedContest={selectedContest}
              onSelectContest={setContest}
            />
          </div>
          <VoteShareChart data={voteShare} loading={chartLoading} />
        </div>
      </div>

      {/* Under / Over Vote Analysis — full-width card below the columns */}
      <div className="mt-6 rounded-card bg-surface p-4 shadow-card">
        <h2 className="mb-3 text-2xl font-bold text-title">Under / Over Vote Analysis</h2>
        <UndervotePanel data={undervotes} loading={chartLoading} />
      </div>
    </main>
  );
}
