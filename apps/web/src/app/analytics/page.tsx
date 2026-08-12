'use client';

import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { useAnalytics } from './hooks/use-analytics';
import VoteShareChart from './components/vote-share-chart';
import UndervotePanel from './components/undervote-panel';
import GeoSelector from './components/geo-selector';
import ContestPicker from './components/contest-picker';

const MapView = dynamic(() => import('./components/map-view'), { ssr: false });

export default function AnalyticsPage() {
  const {
    geoLoading, chartLoading, error, geoSelection,
    regionStatuses, provinceStatuses, cityStatuses,
    voteShare, undervotes,
    contests, selectedContest, setContest,
    selectRegion, selectProvince, selectCity, goToNational,
  } = useAnalytics();

  useEffect(() => {
    goToNational();
  }, [goToNational]);

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-32">
      <h1 className="mb-6 text-4xl font-extrabold text-primary">
        Election Analytics
      </h1>

      {/* Breadcrumb — flex-wrap so long geo names wrap instead of overflowing */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-body">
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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Left column: map + selector */}
        <div className="space-y-6">
          {/* Map View */}
          <div className="rounded-card bg-surface p-4 shadow-card">
            <h2 className="mb-3 text-2xl font-bold text-title">Map View</h2>
            <p className="mb-2 text-xs text-legend">
              Tap a region on the map to drill down, or use the list below.
            </p>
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
            <div className="mt-3 text-xs text-body">
              {geoSelection.level === 'national' && `${regionStatuses.length} regions loaded`}
              {geoSelection.level === 'region' && `${provinceStatuses.length} provinces loaded`}
              {geoSelection.level === 'province' && `${cityStatuses.length} cities loaded`}
            </div>
          </div>

          {/* Geography Selector (touch-friendly list) */}
          <div className="rounded-card bg-surface p-4 shadow-card">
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

        <div className="space-y-6">
          {/* Vote Share Chart */}
          <div className="rounded-card bg-surface p-4 shadow-card">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-2xl font-bold text-title">
                Vote Share {voteShare?.contestName ? `- ${voteShare.contestName}` : ''}
              </h2>
            </div>
            <div className="mb-4">
              <ContestPicker
                contests={contests}
                selectedContest={selectedContest}
                onSelectContest={setContest}
              />
            </div>
            <VoteShareChart data={voteShare} loading={chartLoading} />
          </div>

          {/* Undervote Panel */}
          <div className="rounded-card bg-surface p-4 shadow-card">
            <h2 className="mb-3 text-2xl font-bold text-title">
              Under / Over Vote Analysis
            </h2>
            <UndervotePanel data={undervotes} loading={chartLoading} />
          </div>
        </div>
      </div>
    </main>
  );
}
