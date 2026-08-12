'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API = getApiUrl();

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

interface PrecinctRow {
  acm_id: string;
  reg_name: string;
  prv_name: string;
  mun_name: string;
  brgy_name: string;
  pollplace: string;
  clustered_prec: string;
  registered_voters: number;
  validation_status: string;
}

interface PrecinctData {
  rows: PrecinctRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export default function ValidatePage() {
  const [regions, setRegions] = useState<string[]>([]);
  const [provinces, setProvinces] = useState<string[]>([]);
  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [barangays, setBarangays] = useState<string[]>([]);

  const [selectedRegion, setSelectedRegion] = useState('');
  const [selectedProvince, setSelectedProvince] = useState('');
  const [selectedMunicipality, setSelectedMunicipality] = useState('');
  const [selectedBarangay, setSelectedBarangay] = useState('');
  const [validatedFilter, setValidatedFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [loading, setLoading] = useState({
    regions: false,
    provinces: false,
    municipalities: false,
    barangays: false,
  });

  const [data, setData] = useState<PrecinctData | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [page, setPage] = useState(1);
  const abortRef = useRef<AbortController | null>(null);
  const geoGen = useRef(0);

  useEffect(() => {
    setLoading(prev => ({ ...prev, regions: true }));
    void fetchJson(`${API}/regions`)
      .then(setRegions)
      .catch(() => setRegions([]))
      .finally(() => setLoading(prev => ({ ...prev, regions: false })));
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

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
    setPage(1);
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, validatedFilter, debouncedSearch]);

  const fetchPrecincts = useCallback(async (currentPage: number) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoadingData(true);
    try {
      const params = new URLSearchParams();
      if (selectedRegion) params.set('reg', selectedRegion);
      if (selectedProvince) params.set('prv', selectedProvince);
      if (selectedMunicipality) params.set('mun', selectedMunicipality);
      if (selectedBarangay) params.set('brgy', selectedBarangay);
      if (validatedFilter) params.set('validation_status', validatedFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);
      params.set('page', String(currentPage));
      params.set('limit', '50');

      const res = await fetch(`${API}/precincts?${params}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`API error: ${res.status}`);
      const result: PrecinctData = await res.json();
      if (!controller.signal.aborted) setData(result);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      console.error('Failed to fetch precincts:', err);
      if (!controller.signal.aborted) setData(null);
    } finally {
      if (!controller.signal.aborted) setLoadingData(false);
    }
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, validatedFilter, debouncedSearch]);

  useEffect(() => {
    void fetchPrecincts(page);
  }, [page, fetchPrecincts]);

  const totalPages = data?.totalPages || 0;

  function getStatusBadge(status: string) {
    if (status === 'Yes') {
      return <span className="inline-block rounded bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800">Validated</span>;
    }
    if (status === 'Partial') {
      return <span className="inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Partial</span>;
    }
    return <span className="inline-block rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">Not Scanned</span>;
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 md:px-32">
      <h1 className="mb-6 text-4xl font-extrabold text-primary">
        Precinct Validation
      </h1>

      <div className="mb-6 rounded-card border border-border bg-surface p-4 shadow-card">
        <div className="mb-3">
          <label htmlFor="search-precinct" className="mb-1 block text-sm font-medium text-body">
            Search Precinct ID
          </label>
          <input
            id="search-precinct"
            type="text"
            className="w-full h-10 rounded-input border border-border/80 bg-surface px-3 font-mono text-sm text-fieldValue placeholder:text-body"
            placeholder="Type a precinct ID..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        {/* Two-column on ≥sm, stacked on mobile */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="region-select" className="mb-1 block text-sm font-medium text-body">
              Region
            </label>
            <select
              id="region-select"
              className="w-full h-10 rounded-input border border-border/80 bg-surface px-3 font-mono text-sm text-fieldValue disabled:opacity-50"
              value={selectedRegion}
              onChange={(e) => {
                setSelectedRegion(e.target.value);
                setSelectedProvince('');
                setSelectedMunicipality('');
                setSelectedBarangay('');
              }}
              disabled={loading.regions}
            >
              <option value="">{loading.regions ? 'Loading...' : 'All Regions'}</option>
              {regions.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="province-select" className="mb-1 block text-sm font-medium text-body">
              Province
            </label>
            <select
              id="province-select"
              className="w-full h-10 rounded-input border border-border/80 bg-surface px-3 font-mono text-sm text-fieldValue disabled:opacity-50"
              value={selectedProvince}
              onChange={(e) => {
                setSelectedProvince(e.target.value);
                setSelectedMunicipality('');
                setSelectedBarangay('');
              }}
              disabled={!selectedRegion || loading.provinces}
            >
              <option value="">{loading.provinces ? 'Loading...' : 'All Provinces'}</option>
              {provinces.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="municipality-select" className="mb-1 block text-sm font-medium text-body">
              Municipality
            </label>
            <select
              id="municipality-select"
              className="w-full h-10 rounded-input border border-border/80 bg-surface px-3 font-mono text-sm text-fieldValue disabled:opacity-50"
              value={selectedMunicipality}
              onChange={(e) => {
                setSelectedMunicipality(e.target.value);
                setSelectedBarangay('');
              }}
              disabled={!selectedProvince || loading.municipalities}
            >
              <option value="">{loading.municipalities ? 'Loading...' : 'All Municipalities'}</option>
              {municipalities.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="barangay-select" className="mb-1 block text-sm font-medium text-body">
              Barangay
            </label>
            <select
              id="barangay-select"
              className="w-full h-10 rounded-input border border-border/80 bg-surface px-3 font-mono text-sm text-fieldValue disabled:opacity-50"
              value={selectedBarangay}
              onChange={(e) => setSelectedBarangay(e.target.value)}
              disabled={!selectedMunicipality || loading.barangays}
            >
              <option value="">{loading.barangays ? 'Loading...' : 'All Barangays'}</option>
              {barangays.map(b => <option key={b} value={b}>{b}</option>)}
            </select>
          </div>
        </div>

        <div className="mt-3 border-t border-divider pt-3">
          {/* Group label for the filter chips — not a form control, so a span
              (a <label> must be associated with a control per Web:S6853). */}
          <span className="mb-1 block text-sm font-medium text-body">
            Validation Status
          </span>
          <div className="flex flex-wrap gap-2">
            {[
              { value: '', label: 'All' },
              { value: 'No', label: 'Not Scanned' },
              { value: 'Partial', label: 'Partial' },
              { value: 'Yes', label: 'Validated' },
            ].map(opt => (
              <button
                key={opt.value}
                onClick={() => setValidatedFilter(opt.value)}
                className={`min-h-[40px] rounded-input border px-3 py-1 text-xs font-semibold uppercase tracking-wide transition-colors ${
                  validatedFilter === opt.value
                    ? 'border-primary bg-primary text-surface'
                    : 'border-border bg-surface text-primary hover:bg-zebra'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {data && (
        <div className="mb-3 text-sm text-body">
          Showing {(data.page - 1) * data.limit + 1}–{Math.min(data.page * data.limit, data.total)} of {data.total.toLocaleString()} precincts
          {data.totalPages > 1 && (
            <span className="ml-2">(Page {data.page} of {data.totalPages})</span>
          )}
        </div>
      )}

      <div className="relative">
        {loadingData && data && (
          <div className="absolute inset-0 z-10 flex items-start justify-center bg-surface/60 pt-12">
            <div className="rounded bg-title px-4 py-2 text-sm font-semibold text-surface shadow-card">
              Updating...
            </div>
          </div>
        )}

        {loadingData && !data && (
          <div className="rounded-card border border-border bg-surface p-4 text-center text-sm text-body sm:p-8">
            Loading precincts...
          </div>
        )}

        {data && data.rows.length === 0 && !loadingData && (
          <div className="rounded-card border border-border bg-surface p-4 text-center text-sm text-body sm:p-8">
            No precincts found matching the selected filters.
          </div>
        )}

        {data && data.rows.length > 0 && (
          <div className={loadingData ? 'opacity-50' : ''}>
            {/* 9-column table scrolls horizontally on mobile */}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-t-2 border-b-2 border-title">
              <thead>
                <tr className="text-left text-xs font-semibold uppercase tracking-widest text-title">
                  <th className="px-3 py-3">Precinct ID</th>
                  <th className="px-3 py-3">Region</th>
                  <th className="px-3 py-3">Province</th>
                  <th className="px-3 py-3">Municipality</th>
                  <th className="px-3 py-3">Barangay</th>
                  <th className="px-3 py-3">Polling Place</th>
                  <th className="px-3 py-3">Clustered Precinct</th>
                  <th className="px-3 py-3 text-right">Registered Voters</th>
                  <th className="px-3 py-3 text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((row, i) => (
                  <tr
                    key={row.acm_id}
                    className={`${i % 2 === 0 ? 'bg-surface' : 'bg-zebra'} cursor-pointer transition-colors hover:bg-zebra`}
                    tabIndex={0}
                    onClick={() => { globalThis.location.href = `/validate/${encodeURIComponent(row.acm_id)}`; }}
                    onKeyDown={(e) => { if (e.key === 'Enter') globalThis.location.href = `/validate/${encodeURIComponent(row.acm_id)}`; }}
                  >
                    <td className="px-3 py-2 font-mono text-sm">
                      <Link
                        href={`/validate/${encodeURIComponent(row.acm_id)}`}
                        className="text-primary hover:underline"
                      >
                        {row.acm_id}
                      </Link>
                    </td>
                    <td className="px-3 py-2 text-sm">{row.reg_name}</td>
                    <td className="px-3 py-2 text-sm">{row.prv_name}</td>
                    <td className="px-3 py-2 text-sm">{row.mun_name}</td>
                    <td className="px-3 py-2 text-sm">{row.brgy_name}</td>
                    <td className="px-3 py-2 text-sm">{row.pollplace}</td>
                    <td className="px-3 py-2 font-mono text-sm">{row.clustered_prec}</td>
                    <td className="px-3 py-2 text-right font-mono text-sm tabular-nums">
                      {row.registered_voters?.toLocaleString()}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {getStatusBadge(row.validation_status)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-4">
          <button
            onClick={() => setPage(p => Math.max(1, p - 1))}
            disabled={page <= 1 || loadingData}
            className="min-h-[40px] rounded-card border-2 border-primary bg-primary px-4 py-2 text-xs font-semibold text-surface hover:opacity-90 disabled:opacity-50"
          >
            Previous
          </button>
          <span className="font-mono text-sm text-title">
            Page {page} of {totalPages}
          </span>
          <button
            onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loadingData}
            className="min-h-[40px] rounded-card border-2 border-primary bg-primary px-4 py-2 text-xs font-semibold text-surface hover:opacity-90 disabled:opacity-50"
          >
            Next
          </button>
        </div>
      )}
    </main>
  );
}
