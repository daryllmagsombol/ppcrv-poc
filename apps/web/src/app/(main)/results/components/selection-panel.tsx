'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { CascadingDropdown } from './cascading-dropdown';

interface SelectionPanelProps {
  onSelectionChange: (filters: Record<string, string>) => void;
}

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API = getApiUrl();

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface ContestInfo {
  code: string;
  name: string;
  category: string;
}

const CATEGORY_ORDER = [
  'All','Senator','Party List','Governor','Vice Governor','House of Reps',
  'Provincial Board','Mayor','Vice Mayor','Councilor','BARMM REGIONAL PARLIAMENT',
  'PARLIAMENTARY SECTORAL REPRESENTATIVE','LEGISLATIVE DISTRICT REPRESENTATIVE',
];

export function SelectionPanel({ onSelectionChange }: Readonly<SelectionPanelProps>) {
  const [regions, setRegions] = useState<string[]>([]);
  const [provinces, setProvinces] = useState<string[]>([]);
  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [barangays, setBarangays] = useState<string[]>([]);
  const [votingCenters, setVotingCenters] = useState<string[]>([]);
  const [contestInfos, setContestInfos] = useState<ContestInfo[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [loadingContests, setLoadingContests] = useState(false);

  const [selectedRegion, setSelectedRegion] = useState('');
  const [selectedProvince, setSelectedProvince] = useState('');
  const [selectedMunicipality, setSelectedMunicipality] = useState('');
  const [selectedBarangay, setSelectedBarangay] = useState('');
  const [selectedVC, setSelectedVC] = useState('');
  const [selectedContest, setSelectedContest] = useState('');

  const [loading, setLoading] = useState({
    regions: false,
    provinces: false,
    municipalities: false,
    barangays: false,
    vcs: false,
  });

  // Generation counter to discard stale fetchContests responses
  const fetchGen = useRef(0);
  // Generation counter to discard stale geography fetch responses
  const geoGen = useRef(0);
  // Guards the dataset-aware initial auto-load so it runs only once on mount
  const didAutoLoad = useRef(false);

  useEffect(() => {
    setLoading(prev => ({ ...prev, regions: true }));
    void fetchJson(`${API}/regions`)
      .then(setRegions)
      .catch(() => setRegions([]))
      .finally(() => setLoading(prev => ({ ...prev, regions: false })));
  }, []);

  const fetchContests = useCallback(async (geo: Record<string, string>) => {
    const gen = ++fetchGen.current;
    setLoadingContests(true);
    const params = new URLSearchParams(geo);
    const url = params.toString() ? `${API}/contests?${params}` : `${API}/contests`;
    try {
      const data: ContestInfo[] = await fetchJson(url);
      if (gen !== fetchGen.current) return; // stale response, discard
      const seen = new Set<string>();
      const cats: string[] = ['All'];
      for (const cat of CATEGORY_ORDER) {
        if (cat === 'All') continue;
        if (data.some(c => c.category === cat) && !seen.has(cat)) {
          seen.add(cat);
          cats.push(cat);
        }
      }
      setContestInfos(data);
      setCategories(cats);
      setSelectedCategory(prev => {
        if (prev === 'All' && cats.length > 0) return 'All';
        if (cats.includes(prev)) return prev;
        return cats.length > 0 ? cats[0] : '';
      });
    } catch {
      if (gen !== fetchGen.current) return;
      setContestInfos([]);
      setCategories([]);
      setSelectedCategory('');
    } finally {
      if (gen === fetchGen.current) setLoadingContests(false);
    }
  }, []);

  useEffect(() => {
    void fetchContests({});
  }, [fetchContests]);

  // Auto-select if only one contest in category
  useEffect(() => {
    if (selectedCategory === 'All') return;
    const filtered = contestInfos.filter(c => c.category === selectedCategory);
    if (filtered.length === 1 && selectedContest !== filtered[0].code) {
      setSelectedContest(filtered[0].code);
    }
  }, [selectedCategory, contestInfos, selectedContest]);

  useEffect(() => {
    if (!selectedRegion) { setProvinces([]); setSelectedProvince(''); return; }
    const gen = ++geoGen.current;
    setLoading(prev => ({ ...prev, provinces: true }));
    void fetchJson(`${API}/regions/${encodeURIComponent(selectedRegion)}/provinces`)
      .then(data => { if (gen === geoGen.current) setProvinces(data); })
      .catch(() => { if (gen === geoGen.current) setProvinces([]); })
      .finally(() => { if (gen === geoGen.current) setLoading(prev => ({ ...prev, provinces: false })); });
  }, [selectedRegion]);

  useEffect(() => {
    if (!selectedProvince) { setMunicipalities([]); setSelectedMunicipality(''); return; }
    const gen = ++geoGen.current;
    setLoading(prev => ({ ...prev, municipalities: true }));
    void fetchJson(`${API}/regions/${encodeURIComponent(selectedRegion)}/provinces/${encodeURIComponent(selectedProvince)}/municipalities`)
      .then(data => { if (gen === geoGen.current) setMunicipalities(data); })
      .catch(() => { if (gen === geoGen.current) setMunicipalities([]); })
      .finally(() => { if (gen === geoGen.current) setLoading(prev => ({ ...prev, municipalities: false })); });
  }, [selectedProvince, selectedRegion]);

  useEffect(() => {
    if (!selectedMunicipality) { setBarangays([]); setSelectedBarangay(''); return; }
    const gen = ++geoGen.current;
    setLoading(prev => ({ ...prev, barangays: true }));
    void fetchJson(`${API}/regions/${encodeURIComponent(selectedRegion)}/provinces/${encodeURIComponent(selectedProvince)}/municipalities/${encodeURIComponent(selectedMunicipality)}/barangays`)
      .then(data => { if (gen === geoGen.current) setBarangays(data); })
      .catch(() => { if (gen === geoGen.current) setBarangays([]); })
      .finally(() => { if (gen === geoGen.current) setLoading(prev => ({ ...prev, barangays: false })); });
  }, [selectedMunicipality, selectedProvince, selectedRegion]);

  useEffect(() => {
    if (!selectedBarangay) { setVotingCenters([]); setSelectedVC(''); return; }
    const gen = ++geoGen.current;
    setLoading(prev => ({ ...prev, vcs: true }));
    const vcParams = new URLSearchParams({
      reg: selectedRegion,
      prv: selectedProvince,
      mun: selectedMunicipality,
    });
    void fetchJson(`${API}/barangays/${encodeURIComponent(selectedBarangay)}/voting-centers?${vcParams}`)
      .then(data => { if (gen === geoGen.current) setVotingCenters(data); })
      .catch(() => { if (gen === geoGen.current) setVotingCenters([]); })
      .finally(() => { if (gen === geoGen.current) setLoading(prev => ({ ...prev, vcs: false })); });
  }, [selectedBarangay, selectedRegion, selectedProvince, selectedMunicipality]);

  // Auto-load results on initial mount, dataset-aware:
  // - national datasets: national_only=true → just Senator + Party List
  //   (avoids loading all 5,624 contests).
  // - BARMM (no national contests): load all national-level contests.
  const hasNationalContests = contestInfos.some(
    (c) => c.category === 'Senator' || c.category === 'Party List',
  );

  useEffect(() => {
    if (didAutoLoad.current || loadingContests || contestInfos.length === 0) return;
    didAutoLoad.current = true;
    onSelectionChange(
      hasNationalContests
        ? { level: 'national', national_only: 'true' }
        : { level: 'national' },
    );
  }, [hasNationalContests, contestInfos, loadingContests, onSelectionChange]);

  const buildFilters = useCallback((): Record<string, string> => {
    const filters: Record<string, string> = {};

    if (selectedContest) {
      filters.contest = selectedContest;
    } else if (selectedCategory === 'All') {
      if (!selectedRegion && !selectedProvince && !selectedMunicipality && !selectedBarangay && !selectedVC) {
        if (hasNationalContests) {
          filters.national_only = 'true';
        }
      }
    }

    if (selectedVC) {
      filters.level = 'precinct';
      filters.vc = selectedVC;
    } else if (selectedBarangay) {
      filters.level = 'barangay';
      filters.brgy = selectedBarangay;
    } else if (selectedMunicipality) {
      filters.level = 'municipality';
      filters.mun = selectedMunicipality;
    } else if (selectedProvince) {
      filters.level = 'province';
      filters.prv = selectedProvince;
    } else if (selectedRegion) {
      filters.level = 'region';
      filters.reg = selectedRegion;
    } else {
      filters.level = 'national';
    }

    return filters;
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, selectedVC, selectedContest, selectedCategory, hasNationalContests]);

  const handleSearch = useCallback(() => {
    if (!selectedContest && selectedCategory !== 'All') return;
    onSelectionChange(buildFilters());
  }, [selectedContest, selectedCategory, buildFilters, onSelectionChange]);

  return (
    // Design: filter card — white surface, radius 8, 0.5px border-border, shadow, padding 16
    <div className="rounded-card border border-border bg-surface p-4 shadow-card">
      <h2 className="text-2xl font-bold text-title">Selection</h2>

      {/* Design: 5 geography dropdowns stacked, title-case labels */}
      <div className="mt-4 flex flex-col gap-4">
        <CascadingDropdown
          label="Region"
          options={regions.map(r => ({ value: r, label: r }))}
          value={selectedRegion}
          onChange={(e) => {
            setSelectedRegion(e.target.value);
            setSelectedProvince('');
            setSelectedMunicipality('');
            setSelectedBarangay('');
            setSelectedVC('');
            setSelectedContest('');
            void fetchContests({ reg: e.target.value });
          }}
          loading={loading.regions}
        />
        <CascadingDropdown
          label="Province"
          options={provinces.map(p => ({ value: p, label: p }))}
          value={selectedProvince}
          onChange={(e) => {
            setSelectedProvince(e.target.value);
            setSelectedMunicipality('');
            setSelectedBarangay('');
            setSelectedVC('');
            setSelectedContest('');
            void fetchContests({ reg: selectedRegion, prv: e.target.value });
          }}
          disabled={!selectedRegion}
          loading={loading.provinces}
        />
        <CascadingDropdown
          label="Municipality"
          options={municipalities.map(m => ({ value: m, label: m }))}
          value={selectedMunicipality}
          onChange={(e) => {
            setSelectedMunicipality(e.target.value);
            setSelectedBarangay('');
            setSelectedVC('');
            setSelectedContest('');
            void fetchContests({ reg: selectedRegion, prv: selectedProvince, mun: e.target.value });
          }}
          disabled={!selectedProvince}
          loading={loading.municipalities}
        />
        <CascadingDropdown
          label="Barangay"
          options={barangays.map(b => ({ value: b, label: b }))}
          value={selectedBarangay}
          onChange={(e) => {
            setSelectedBarangay(e.target.value);
            setSelectedVC('');
            setSelectedContest('');
            void fetchContests({ reg: selectedRegion, prv: selectedProvince, mun: selectedMunicipality, brgy: e.target.value });
          }}
          disabled={!selectedMunicipality}
          loading={loading.barangays}
        />
        <CascadingDropdown
          label="Voting Center"
          options={votingCenters.map(v => ({ value: v, label: v }))}
          value={selectedVC}
          // M2: Clear selectedContest on VC change (consistent with other handlers)
          onChange={(e) => {
            setSelectedVC(e.target.value);
            setSelectedContest('');
          }}
          disabled={!selectedBarangay}
          loading={loading.vcs}
        />
      </div>

      {/* Design: 0.5px divider between geography and election-type sections */}
      <div className="my-4 border-t border-border" />

      <h2 className="text-2xl font-bold text-title">Election Type</h2>
      <div className="mt-4 flex flex-col gap-4">
        {/* Category dropdown */}
        <CascadingDropdown
          label="Type"
          options={categories.map(c => ({ value: c, label: c }))}
          value={selectedCategory}
          onChange={(e) => {
            setSelectedCategory(e.target.value);
            setSelectedContest('');
          }}
          disabled={categories.length === 0}
        />
        {selectedCategory !== 'All' && (
          <CascadingDropdown
            label="Contest"
            options={contestInfos
              .filter(c => c.category === selectedCategory || !selectedCategory)
              .map(c => ({ value: c.code, label: c.name }))}
            value={selectedContest}
            onChange={(e) => setSelectedContest(e.target.value)}
            disabled={contestInfos.length === 0 && !loadingContests}
            loading={loadingContests}
            placeholder={loadingContests ? 'Loading...' : 'Select Contest'}
          />
        )}
      </div>

      {/* Design: Apply (primary, full width) */}
      <div className="mt-5">
        <button
          type="button"
          onClick={handleSearch}
          className="flex h-10 w-full items-center justify-center gap-2 rounded-card border-2 border-primary bg-primary px-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
        >
          {/* Design: optional 24px login icon */}
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-6 w-6 shrink-0">
            <path
              d="M15 3h4a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1h-4"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="m10 17 5-5-5-5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M15 12H3"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Apply
        </button>
      </div>
    </div>
  );
}
