'use client';

import { useState, useCallback, useEffect, useRef } from 'react';
import { RegionStatus, ProvinceStatus, CityStatus, VoteShareResponse, GeoSelection, ContestItem } from '../types';

const API_ORIGIN = process.env.NEXT_PUBLIC_API_URL || '';
const API = API_ORIGIN + '/api/analytics';
const CONTESTS_API = API_ORIGIN + '/api/contests';

/** Cache key for a city/municipality list under `${region}/${province}`. */
export function cityCacheKey(region: string, province: string): string {
  return `${region}/${province}`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`API error: ${res.status}`);
  return res.json() as Promise<T>;
}

export function useAnalytics() {
  // Root regions (national level) — start in loading state so the initial
  // render never flashes an empty "no data" UI before the first fetch begins.
  const [regionsLoading, setRegionsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [geoSelection, setGeoSelection] = useState<GeoSelection>({ level: 'national' });
  const [regionStatuses, setRegionStatuses] = useState<RegionStatus[]>([]);

  // Tree children caches — keyed per parent so multiple branches can be
  // expanded independently (the old flat states only held ONE region's
  // provinces / ONE province's cities at a time).
  const [provincesByRegion, setProvincesByRegion] = useState<Record<string, ProvinceStatus[]>>({});
  const [citiesByParent, setCitiesByParent] = useState<Record<string, CityStatus[]>>({});
  const [loadingProvinces, setLoadingProvinces] = useState<Record<string, boolean>>({});
  const [loadingCities, setLoadingCities] = useState<Record<string, boolean>>({});

  // Charts — separate loading flags so a refetch of one panel is visible
  // without blanking or spinning the other.
  const [voteShare, setVoteShare] = useState<VoteShareResponse | null>(null);
  const [voteShareLoading, setVoteShareLoading] = useState(false);
  const [contests, setContests] = useState<ContestItem[]>([]);
  const [loadingContests, setLoadingContests] = useState(false);
  // No hardcoded code: the default is derived from the fetched contest list,
  // since seeded datasets vary (e.g. BARMM-only has no national codes).
  const [selectedContest, setSelectedContest] = useState('');

  /** Stale-response guard — incremented on every fetch so an older in-flight
   *  response is discarded when a newer one completes first. */
  const fetchGen = useRef(0);

  /** Fetch the contest list scoped to the given geography. */
  const fetchContests = useCallback(async (geo?: GeoSelection) => {
    const gen = ++fetchGen.current;
    setLoadingContests(true);
    const params = new URLSearchParams();
    if (geo?.region) params.set('reg', geo.region);
    if (geo?.province) params.set('prv', geo.province);
    if (geo?.city) params.set('mun', geo.city);
    const url = params.toString() ? `${CONTESTS_API}?${params}` : CONTESTS_API;
    try {
      const list = await fetchJson<ContestItem[]>(url);
      if (gen !== fetchGen.current) return;
      setContests(list);
      setSelectedContest((prev) => {
        if (list.some((c) => c.code === prev)) return prev;
        const fallback = list.find((c) => c.category === 'Senator') ?? list[0];
        return fallback?.code ?? '';
      });
    } catch (err) {
      if (gen !== fetchGen.current) return;
      console.error('Failed to load contests', err);
      setContests([]);
      setSelectedContest('');
    } finally {
      if (gen === fetchGen.current) setLoadingContests(false);
    }
  }, []);

  // Re-fetch contests whenever the geographic scope changes.
  useEffect(() => {
    void fetchContests(geoSelection);
  }, [fetchContests, geoSelection]);

  // --- Geography fetching ---------------------------------------------------

  const loadRegions = useCallback(async (): Promise<RegionStatus[]> => {
    setRegionsLoading(true);
    setError(null);
    try {
      const statuses = await fetchJson<RegionStatus[]>(`${API}/geography-status`);
      setRegionStatuses(statuses);
      return statuses;
    } catch (err: any) {
      setError(err.message);
      return [];
    } finally {
      setRegionsLoading(false);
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

  // --- Chart fetching -------------------------------------------------------

  const loadVoteShare = useCallback(async (contest: string, geo: GeoSelection) => {
    setVoteShareLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('contest', contest);
      if (geo.region) params.set('reg', geo.region);
      if (geo.province) params.set('prv', geo.province);
      if (geo.city) params.set('mun', geo.city);
      const data = await fetchJson<VoteShareResponse>(`${API}/vote-share?${params}`);
      const code = data.contest || contest;
      const match = contests.find((c: ContestItem) => c.code === code);
      data.contestName = match?.name || code;
      setVoteShare(data);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setVoteShareLoading(false);
    }
  }, [contests]);

  const reloadContestData = useCallback(async (contest: string, geo: GeoSelection) => {
    await loadVoteShare(contest, geo);
  }, [loadVoteShare]);

  // --- Selection actions (charts update; tree children prefetch) ------------

  const selectContest = useCallback((code: string) => {
    setSelectedContest(code);
    void reloadContestData(code, geoSelection);
  }, [geoSelection, reloadContestData]);

  const selectRegion = useCallback(async (region: string) => {
    const sel: GeoSelection = { level: 'region', region };
    setGeoSelection(sel);
    void ensureProvinces(region);
    await reloadContestData(selectedContest, sel);
  }, [ensureProvinces, reloadContestData, selectedContest]);

  const selectProvince = useCallback(async (region: string, province: string) => {
    const sel: GeoSelection = { level: 'province', region, province };
    setGeoSelection(sel);
    void ensureCities(region, province);
    await reloadContestData(selectedContest, sel);
  }, [ensureCities, reloadContestData, selectedContest]);

  const selectCity = useCallback(async (region: string, province: string, city: string) => {
    const sel: GeoSelection = { level: 'city', region, province, city };
    setGeoSelection(sel);
    await reloadContestData(selectedContest, sel);
  }, [reloadContestData, selectedContest]);

  const goToNational = useCallback(async () => {
    const statuses = await loadRegions();
    // Single-region dataset (e.g. BARMM-only export): pre-select that region
    // so charts, tree, and breadcrumb scope to it from the first paint.
    let sel: GeoSelection = { level: 'national' };
    if (statuses.length === 1 && statuses[0].name === 'BARMM') {
      sel = { level: 'region', region: 'BARMM' };
      setGeoSelection(sel);
      void ensureProvinces('BARMM');
    } else {
      setGeoSelection(sel);
    }
    await reloadContestData(selectedContest, sel);
  }, [loadRegions, ensureProvinces, reloadContestData, selectedContest]);

  return {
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
    loadingContests,
    selectedContest,
    selectContest,
    selectRegion,
    selectProvince,
    selectCity,
    goToNational,
  };
}
