'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { RegionStatus, ProvinceStatus, CityStatus, GeoSelection } from '../../analytics/types';

const API_ORIGIN = process.env.NEXT_PUBLIC_API_URL || '';
const API = API_ORIGIN + '/api/analytics';
const ER_API = API_ORIGIN + '/api/er-dashboard';

export interface ErStats {
  totalPrecincts: number;
  electronicPrecincts: number;
  completeScannedPrecincts: number;
}

export const EMPTY_STATS: ErStats = {
  totalPrecincts: 0,
  electronicPrecincts: 0,
  completeScannedPrecincts: 0,
};

/** Cache key for a city/municipality list under `${region}/${province}`. */
export function cityCacheKey(region: string, province: string): string {
  return `${region}/${province}`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json() as Promise<T>;
}

export function useErDashboard() {
  const [error, setError] = useState<string | null>(null);
  const [geoSelection, setGeoSelection] = useState<GeoSelection>({ level: 'national' });
  const [regionStatuses, setRegionStatuses] = useState<RegionStatus[]>([]);

  // Tree children caches — same per-parent pattern as the analytics page so
  // multiple branches can be expanded independently.
  const [provincesByRegion, setProvincesByRegion] = useState<Record<string, ProvinceStatus[]>>({});
  const [citiesByParent, setCitiesByParent] = useState<Record<string, CityStatus[]>>({});
  const [loadingProvinces, setLoadingProvinces] = useState<Record<string, boolean>>({});
  const [loadingCities, setLoadingCities] = useState<Record<string, boolean>>({});

  // ER precinct stats for the current selection.
  const [stats, setStats] = useState<ErStats>(EMPTY_STATS);
  const [statsLoading, setStatsLoading] = useState(false);

  /** Stale-response guard — discard older in-flight responses. */
  const fetchGen = useRef(0);

  // --- ER stats fetching ----------------------------------------------------

  const loadStats = useCallback(async (geo: GeoSelection) => {
    const gen = ++fetchGen.current;
    setStatsLoading(true);
    const params = new URLSearchParams();
    if (geo.region) params.set('reg', geo.region);
    if (geo.province) params.set('prv', geo.province);
    if (geo.city) params.set('mun', geo.city);
    const qs = params.toString();
    try {
      const data = await fetchJson<ErStats>(qs ? `${ER_API}?${qs}` : ER_API);
      if (gen !== fetchGen.current) return;
      setStats(data);
    } catch (err: any) {
      if (gen !== fetchGen.current) return;
      setError(err.message);
      setStats(EMPTY_STATS);
    } finally {
      if (gen === fetchGen.current) setStatsLoading(false);
    }
  }, []);

  // Refetch stats whenever the geographic scope changes.
  useEffect(() => {
    void loadStats(geoSelection);
  }, [loadStats, geoSelection]);

  // --- Geography fetching ---------------------------------------------------

  const loadRegions = useCallback(async (): Promise<RegionStatus[]> => {
    setError(null);
    try {
      const statuses = await fetchJson<RegionStatus[]>(`${API}/geography-status`);
      setRegionStatuses(statuses);
      return statuses;
    } catch (err: any) {
      setError(err.message);
      return [];
    }
  }, []);

  /** Fetch (once) the province list for a region into the tree cache. */
  const ensureProvinces = useCallback(async (region: string) => {
    if (provincesByRegion[region] || loadingProvinces[region]) return;
    setLoadingProvinces(prev => ({ ...prev, [region]: true }));
    setError(null);
    try {
      const data = await fetchJson<ProvinceStatus[]>(
        `${API}/geography-status/regions/${encodeURIComponent(region)}`,
      );
      setProvincesByRegion(prev => ({ ...prev, [region]: data }));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoadingProvinces(prev => ({ ...prev, [region]: false }));
    }
  }, [provincesByRegion, loadingProvinces]);

  /** Fetch (once) the city/municipality list for a province into the tree cache. */
  const ensureCities = useCallback(async (region: string, province: string) => {
    const key = cityCacheKey(region, province);
    if (citiesByParent[key] || loadingCities[key]) return;
    setLoadingCities(prev => ({ ...prev, [key]: true }));
    setError(null);
    try {
      const data = await fetchJson<CityStatus[]>(
        `${API}/geography-status/regions/${encodeURIComponent(region)}/provinces/${encodeURIComponent(province)}`,
      );
      setCitiesByParent(prev => ({ ...prev, [key]: data }));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoadingCities(prev => ({ ...prev, [key]: false }));
    }
  }, [citiesByParent, loadingCities]);

  // --- Selection actions (stats update; tree children prefetch) -------------

  const selectRegion = useCallback(async (region: string) => {
    const sel: GeoSelection = { level: 'region', region };
    setGeoSelection(sel);
    void ensureProvinces(region);
  }, [ensureProvinces]);

  const selectProvince = useCallback(async (region: string, province: string) => {
    const sel: GeoSelection = { level: 'province', region, province };
    setGeoSelection(sel);
    void ensureCities(region, province);
  }, [ensureCities]);

  const selectCity = useCallback(async (region: string, province: string, city: string) => {
    const sel: GeoSelection = { level: 'city', region, province, city };
    setGeoSelection(sel);
  }, []);

  const goToNational = useCallback(async () => {
    const statuses = await loadRegions();
    // Single-region dataset (e.g. BARMM-only export): pre-select that region
    // so the tree and stats scope to it from the first paint.
    if (statuses.length === 1 && statuses[0].name === 'BARMM') {
      const sel: GeoSelection = { level: 'region', region: 'BARMM' };
      setGeoSelection(sel);
      void ensureProvinces('BARMM');
    } else {
      setGeoSelection({ level: 'national' });
    }
  }, [loadRegions, ensureProvinces]);

  return {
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
  };
}
