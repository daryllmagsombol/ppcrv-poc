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
  scan_count?: number;
  has_electronic?: boolean;
  transmission_status?: string;
  discrepancy?: string;
}

interface PrecinctData {
  rows: PrecinctRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/* ------------------------------------------------------------------ */
/* Design helpers (no nested ternaries; statuses map to tokens/classes) */
/* ------------------------------------------------------------------ */

// Status label shown in the table and mobile cards.
function getStatusText(status: string): string {
  if (status === 'Yes') return 'Complete';
  if (status === 'Partial') return 'Partial';
  return 'None';
}

// Plain text color for the table Status cell (design: badge-free text).
function getStatusTextClass(status: string): string {
  if (status === 'Yes') return 'text-green-700';
  if (status === 'Partial') return 'text-amber-700';
  return 'text-alert'; // exactly the alert token value
}

// Pill colors for the mobile cards (red-100 == the design's red pill bg).
function getStatusPillClass(status: string): string {
  if (status === 'Yes') return 'bg-green-100 text-green-700';
  if (status === 'Partial') return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-alert';
}

function getTransmissionText(value: string): string {
  return value === 'Complete' ? 'Complete' : 'No Data';
}

function getTransmissionTextClass(value: string): string {
  return value === 'Complete' ? 'text-green-700' : 'text-body';
}

function getTransmissionPillClass(value: string): string {
  return value === 'Complete' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-body';
}

function getDiscrepancyTextClass(value: string): string {
  if (value === 'Yes') return 'text-alert';
  if (value === 'No') return 'text-green-700';
  return 'text-body';
}

function getDiscrepancyPillClass(value: string): string {
  if (value === 'Yes') return 'bg-red-100 text-alert';
  if (value === 'No') return 'bg-green-100 text-green-700';
  return 'bg-gray-100 text-body';
}

type PageItem = { type: 'page'; page: number } | { type: 'ellipsis'; key: string };

// Compact numbered page list: always shows first/last, windows around the
// current page, and a keyed ellipsis for the gap (key derived from the next
// page number, not an array index).
function getPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    const items: PageItem[] = [];
    for (let i = 1; i <= total; i += 1) {
      items.push({ type: 'page', page: i });
    }
    return items;
  }
  const wanted = new Set([1, 2, current - 1, current, current + 1, total - 1, total]);
  const pages = [...wanted].filter((p) => p >= 1 && p <= total).sort((a, b) => a - b);
  const items: PageItem[] = [];
  let prev = 0;
  for (const p of pages) {
    if (p - prev > 1) {
      items.push({ type: 'ellipsis', key: `gap-${p}` });
    }
    items.push({ type: 'page', page: p });
    prev = p;
  }
  return items;
}

/* ------------------------------------------------------------------ */
/* Small icons (chevron 14×14 in body color; pagination arrows)          */
/* ------------------------------------------------------------------ */

function ChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M3.5 5.25L7 8.75l3.5-3.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowLeftIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10 3.5L5.5 8l4.5 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowRightIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M6 3.5L10.5 8 6 12.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Filter select — h-10, radius 6, 0.5 border, chevron, body value     */
/* ------------------------------------------------------------------ */

interface FilterSelectProps {
  id: string;
  label?: string;
  ariaLabel?: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  loading?: boolean;
  placeholder: string;
  children: React.ReactNode;
}

function FilterSelect({
  id,
  label,
  ariaLabel,
  value,
  onChange,
  disabled = false,
  loading = false,
  placeholder,
  children,
}: Readonly<FilterSelectProps>) {
  return (
    <div>
      {label && (
        <label htmlFor={id} className="mb-2 block text-base font-semibold text-body">
          {label}
        </label>
      )}
      <div className="relative">
        <select
          id={id}
          aria-label={ariaLabel}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          disabled={disabled || loading}
          className="h-10 w-full appearance-none rounded-input border-[0.5px] border-border bg-surface px-3 pr-9 text-sm font-medium text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
        >
          <option value="">{loading ? 'Loading...' : placeholder}</option>
          {children}
        </select>
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-body">
          <ChevronIcon />
        </span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Text filter input — matches FilterSelect styling (h-10, radius 6)    */
/* ------------------------------------------------------------------ */

interface FilterInputProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
}

function FilterInput({
  id,
  label,
  value,
  onChange,
  placeholder,
}: Readonly<FilterInputProps>) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-base font-semibold text-body">
        {label}
      </label>
      <input
        type="text"
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-10 w-full rounded-input border-[0.5px] border-border bg-surface px-3 text-sm font-medium text-body placeholder:text-legend focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Multi-select status buttons — union filter, ALL when empty           */
/* ------------------------------------------------------------------ */

const STATUS_OPTIONS = [
  { value: 'PARTIAL', label: 'PARTIAL SCANNED' },
  { value: 'COMPLETE', label: 'COMPLETE SCANNED' },
  { value: 'WITH_ELECTRONIC', label: 'WITH ELECTRONIC DATA' },
  { value: 'NO_ELECTRONIC', label: 'NO ELECTRONIC DATA' },
  { value: 'NO_DATA', label: 'NO DATA' },
];

const DISCREPANCY_OPTIONS = [
  { value: 'YES', label: 'YES' },
  { value: 'NO', label: 'NO' },
];

function getElectronicCounterpart(value: string): string | null {
  if (value === 'WITH_ELECTRONIC') return 'NO_ELECTRONIC';
  if (value === 'NO_ELECTRONIC') return 'WITH_ELECTRONIC';
  return null;
}

interface FilterButtonGroupProps {
  selected: string[];
  onToggle: (value: string) => void;
  onClear: () => void;
  options: { value: string; label: string }[];
  ariaLabel: string;
}

function FilterButtonGroup({
  selected,
  onToggle,
  onClear,
  options,
  ariaLabel,
}: Readonly<FilterButtonGroupProps>) {
  const allActive = selected.length === 0;
  const activeClasses =
    'h-10 rounded-input border-2 border-primary bg-primary px-4 text-sm font-semibold text-surface';
  const inactiveClasses =
    'h-10 rounded-input border-[0.5px] border-border bg-surface px-4 text-sm font-medium text-body hover:bg-zebra';
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label={ariaLabel}>
      <button
        type="button"
        aria-pressed={allActive}
        onClick={onClear}
        className={allActive ? activeClasses : inactiveClasses}
      >
        ALL
      </button>
      {options.map(option => {
        const active = selected.includes(option.value);
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(option.value)}
            className={active ? activeClasses : inactiveClasses}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Mobile precinct card (rendered below md instead of the table)        */
/* ------------------------------------------------------------------ */

function PrecinctCard({ row }: Readonly<{ row: PrecinctRow }>) {
  return (
    <article className="mx-auto w-full max-w-[370px] rounded-card border-[0.5px] border-border bg-surface p-4 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <span className="text-base font-medium text-body">Precinct ID</span>
        <span className={`rounded-xl px-3 py-1 text-xs font-semibold ${getStatusPillClass(row.validation_status)}`}>
          {getStatusText(row.validation_status)}
        </span>
      </div>
      <p className="mt-1 text-2xl font-bold text-fieldValue">{row.acm_id}</p>

      <div className="mt-3 flex flex-wrap gap-2">
        <span className={`rounded-xl px-3 py-1 text-xs font-semibold ${getTransmissionPillClass(row.transmission_status || 'No Data')}`}>
          Transmission: {getTransmissionText(row.transmission_status || 'No Data')}
        </span>
        <span className={`rounded-xl px-3 py-1 text-xs font-semibold ${getDiscrepancyPillClass(row.discrepancy || 'No Data')}`}>
          Discrepancy: {row.discrepancy || 'No Data'}
        </span>
      </div>

      <div className="my-4 border-t-[0.5px] border-divider" />

      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-base font-medium text-body">Clustered Precinct</p>
          <p className="mt-1 text-base font-bold text-title">{row.clustered_prec}</p>
          {row.pollplace && <p className="mt-0.5 text-sm text-body">{row.pollplace}</p>}
        </div>
        <div>
          <p className="text-base font-medium text-body">Registered Voters</p>
          <p className="mt-1 text-base font-bold tabular-nums text-title">
            {row.registered_voters?.toLocaleString()}
          </p>
        </div>
      </div>

      <Link
        href={`/validate/${encodeURIComponent(row.acm_id)}`}
        className="mt-4 flex h-10 w-full items-center justify-center rounded-card border-2 border-primary text-base font-semibold text-primary hover:opacity-90"
      >
        View Details
      </Link>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Pagination — 34×34 page pills + arrow icons                         */
/* ------------------------------------------------------------------ */

interface PaginationProps {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
}

function Pagination({ page, totalPages, onPageChange, disabled = false }: Readonly<PaginationProps>) {
  const items = getPageItems(page, totalPages);
  return (
    <nav className="mt-4 flex items-center justify-center gap-1.5" aria-label="Pagination">
      <button
        type="button"
        onClick={() => onPageChange(Math.max(1, page - 1))}
        disabled={page <= 1 || disabled}
        aria-label="Previous page"
        className="flex h-[34px] w-[34px] items-center justify-center rounded-input border border-border bg-surface text-primary hover:bg-zebra disabled:opacity-50"
      >
        <ArrowLeftIcon />
      </button>
      {items.map((item) =>
        item.type === 'ellipsis' ? (
          <span
            key={item.key}
            className="flex h-[34px] w-[34px] items-center justify-center text-sm text-body"
          >
            …
          </span>
        ) : (
          <button
            key={item.page}
            type="button"
            onClick={() => onPageChange(item.page)}
            disabled={disabled}
            aria-current={item.page === page ? 'page' : undefined}
            className={`flex h-[34px] w-[34px] items-center justify-center rounded-input text-sm font-semibold ${
              item.page === page ? 'bg-primary text-surface' : 'bg-surface text-primary hover:bg-zebra'
            }`}
          >
            {item.page}
          </button>
        )
      )}
      <button
        type="button"
        onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        disabled={page >= totalPages || disabled}
        aria-label="Next page"
        className="flex h-[34px] w-[34px] items-center justify-center rounded-input border border-border bg-surface text-primary hover:bg-zebra disabled:opacity-50"
      >
        <ArrowRightIcon />
      </button>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                 */
/* ------------------------------------------------------------------ */

export default function ValidatePage() {
  const [regions, setRegions] = useState<string[]>([]);
  const [provinces, setProvinces] = useState<string[]>([]);
  const [municipalities, setMunicipalities] = useState<string[]>([]);
  const [barangays, setBarangays] = useState<string[]>([]);

  const [selectedRegion, setSelectedRegion] = useState('');
  const [selectedProvince, setSelectedProvince] = useState('');
  const [selectedMunicipality, setSelectedMunicipality] = useState('');
  const [selectedBarangay, setSelectedBarangay] = useState('');
  const [statusFilters, setStatusFilters] = useState<string[]>([]);
  const [discrepancyFilter, setDiscrepancyFilter] = useState('');

  // Precinct Id search — debounced so typing doesn't fire a request per key
  const [precinctSearchInput, setPrecinctSearchInput] = useState('');
  const [precinctSearch, setPrecinctSearch] = useState('');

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

  const toggleStatusFilter = (value: string) => {
    const electronicCounterpart = getElectronicCounterpart(value);
    setStatusFilters(prev => {
      if (prev.includes(value)) return prev.filter(v => v !== value);
      if (value === 'NO_DATA') return ['NO_DATA'];
      return [...prev.filter(v => v !== 'NO_DATA' && v !== electronicCounterpart), value];
    });
    if (value === 'NO_DATA') setDiscrepancyFilter('');
  };

  const toggleDiscrepancyFilter = (value: string) => {
    setDiscrepancyFilter(prev => (prev === value ? '' : value));
  };

  useEffect(() => {
    setLoading(prev => ({ ...prev, regions: true }));
    void fetchJson(`${API}/regions`)
      .then(setRegions)
      .catch(() => setRegions([]))
      .finally(() => setLoading(prev => ({ ...prev, regions: false })));
  }, []);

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
    const timer = setTimeout(() => setPrecinctSearch(precinctSearchInput.trim()), 500);
    return () => clearTimeout(timer);
  }, [precinctSearchInput]);

  useEffect(() => {
    setPage(1);
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, statusFilters, discrepancyFilter, precinctSearch]);

  const fetchPrecincts = useCallback(async (currentPage: number) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoadingData(true);
    try {
      const params = new URLSearchParams();
      if (precinctSearch) params.set('search', precinctSearch);
      if (selectedRegion) params.set('reg', selectedRegion);
      if (selectedProvince) params.set('prv', selectedProvince);
      if (selectedMunicipality) params.set('mun', selectedMunicipality);
      if (selectedBarangay) params.set('brgy', selectedBarangay);
      if (statusFilters.length > 0) params.set('validation_status', statusFilters.join(','));
      if (discrepancyFilter) params.set('discrepancy', discrepancyFilter);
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
  }, [selectedRegion, selectedProvince, selectedMunicipality, selectedBarangay, statusFilters, discrepancyFilter, precinctSearch]);

  useEffect(() => {
    void fetchPrecincts(page);
  }, [page, fetchPrecincts]);

  const totalPages = data?.totalPages || 0;

  return (
    <main className="mx-auto w-full max-w-[1440px] px-4 pb-8 pt-10 md:px-8 lg:px-16 xl:px-32">
      {/* §3.3 page title — Open Sans ExtraBold 40/54, primary. The 3px
           active-nav underline lives in the header (design "Line 1"). */}
      <h1 className="text-[32px] font-extrabold leading-[44px] text-primary md:text-[40px] md:leading-[54px]">
        Precinct Validation
      </h1>

      {/* Filter card — full-width, radius 8, 0.5 border, card shadow */}
      <section className="mt-6 rounded-card border-[0.5px] border-border bg-surface shadow-card">
        <div className="p-4 md:p-6">
          <h2 className="text-2xl font-bold text-title">Selection</h2>

          <div className="mt-4">
            <FilterInput
              id="precinct-id-input"
              label="Precinct Id"
              value={precinctSearchInput}
              onChange={setPrecinctSearchInput}
              placeholder="Enter precinct id to search"
            />
          </div>

          {/* 2×2 dropdown grid (~559px columns on desktop, 16px gap) */}
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            <FilterSelect
              id="region-select"
              label="Region"
              value={selectedRegion}
              onChange={(v) => {
                setSelectedRegion(v);
                setSelectedProvince('');
                setSelectedMunicipality('');
                setSelectedBarangay('');
              }}
              disabled={loading.regions}
              placeholder="Select region"
            >
              {regions.map(r => <option key={r} value={r}>{r}</option>)}
            </FilterSelect>
            <FilterSelect
              id="province-select"
              label="Province"
              value={selectedProvince}
              onChange={(v) => {
                setSelectedProvince(v);
                setSelectedMunicipality('');
                setSelectedBarangay('');
              }}
              disabled={!selectedRegion || loading.provinces}
              placeholder="Select province"
            >
              {provinces.map(p => <option key={p} value={p}>{p}</option>)}
            </FilterSelect>
            <FilterSelect
              id="municipality-select"
              label="Municipality"
              value={selectedMunicipality}
              onChange={(v) => {
                setSelectedMunicipality(v);
                setSelectedBarangay('');
              }}
              disabled={!selectedProvince || loading.municipalities}
              placeholder="Select municipality"
            >
              {municipalities.map(m => <option key={m} value={m}>{m}</option>)}
            </FilterSelect>
            <FilterSelect
              id="barangay-select"
              label="Barangay"
              value={selectedBarangay}
              onChange={setSelectedBarangay}
              disabled={!selectedMunicipality || loading.barangays}
              placeholder="Select barangay"
            >
              {barangays.map(b => <option key={b} value={b}>{b}</option>)}
            </FilterSelect>
          </div>

          {/* 0.5 divider, then Validation Status section */}
          <div className="mt-5 border-t-[0.5px] border-border pt-5">
            <h2 className="text-2xl font-bold text-title">Validation Status</h2>
            <div className="mt-4">
              <FilterButtonGroup
                selected={statusFilters}
                onToggle={toggleStatusFilter}
                onClear={() => setStatusFilters([])}
                options={STATUS_OPTIONS}
                ariaLabel="Validation Status"
              />
            </div>

            <div className="mt-4">
              <p className="mb-2 text-base font-semibold text-body">Discrepancy</p>
              <FilterButtonGroup
                selected={discrepancyFilter ? [discrepancyFilter] : []}
                onToggle={toggleDiscrepancyFilter}
                onClear={() => setDiscrepancyFilter('')}
                options={DISCREPANCY_OPTIONS}
                ariaLabel="Discrepancy"
              />
            </div>

            <button
              type="button"
              onClick={() => void fetchPrecincts(page)}
              className="mt-4 h-10 w-full rounded-card border-2 border-primary bg-primary text-base font-semibold text-surface hover:opacity-90"
            >
              Apply
            </button>
          </div>
        </div>
      </section>

      {data && (
        <>
          <hr className="mt-10 border-t-[0.5px] border-border" />
          <p className="mt-10 mb-6 text-lg text-title">
            Showing {(data.page - 1) * data.limit + 1} to {Math.min(data.page * data.limit, data.total)} of {data.total.toLocaleString()} Precincts (Page {data.page} of {data.totalPages})
          </p>
        </>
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
          <div className="rounded-card border-[0.5px] border-border bg-surface p-4 text-center text-sm text-body shadow-card sm:p-8">
            Loading precincts...
          </div>
        )}

        {data?.rows.length === 0 && !loadingData && (
          <div className="rounded-card border-[0.5px] border-border bg-surface p-4 text-center text-sm text-body shadow-card sm:p-8">
            No precincts found matching the selected filters.
          </div>
        )}

        {data && data.rows.length > 0 && (
          <div className={loadingData ? 'opacity-50' : ''}>
            {/* Precinct cards — below md */}
            <div className="space-y-4 md:hidden">
              {data.rows.map(row => <PrecinctCard key={row.acm_id} row={row} />)}
            </div>

            {/* 10-column table — md and up */}
            <div className="hidden overflow-x-auto md:block">
              <div className="overflow-hidden rounded-card border-[0.5px] border-border bg-surface shadow-card">
                <table className="w-full min-w-[1120px] xl:min-w-0">
                  <thead>
                    <tr className="bg-primary text-left text-base font-medium text-surface">
                      <th className="px-4 py-4">Precinct ID</th>
                      <th className="px-4 py-4">Region</th>
                      <th className="px-4 py-4">Province</th>
                      <th className="px-4 py-4">Municipality</th>
                      <th className="px-4 py-4">Barangay</th>
                      <th className="px-4 py-4">Clustered Precinct</th>
                      <th className="px-4 py-4 text-right">Registered Voters</th>
                      <th className="px-4 py-4 text-right">Scan Status</th>
                      <th className="px-4 py-4 text-right">Transmission Status</th>
                      <th className="px-4 py-4 text-right">Discrepancy</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row) => (
                      <tr
                        key={row.acm_id}
                        className="cursor-pointer border-b-[0.5px] border-divider even:bg-zebra transition-colors hover:bg-zebra"
                        tabIndex={0}
                        onClick={() => { globalThis.location.href = `/validate/${encodeURIComponent(row.acm_id)}`; }}
                        onKeyDown={(e) => { if (e.key === 'Enter') globalThis.location.href = `/validate/${encodeURIComponent(row.acm_id)}`; }}
                      >
                        <td className="px-4 py-4">
                          <Link
                            href={`/validate/${encodeURIComponent(row.acm_id)}`}
                            className="text-base font-semibold text-primary hover:underline"
                          >
                            {row.acm_id}
                          </Link>
                        </td>
                        <td className="px-4 py-4 text-base font-semibold text-body">{row.reg_name}</td>
                        <td className="px-4 py-4 text-base font-semibold text-body">{row.prv_name}</td>
                        <td className="px-4 py-4 text-base font-semibold text-body">{row.mun_name}</td>
                        <td className="px-4 py-4 text-base font-semibold text-body">{row.brgy_name}</td>
                        <td className="px-4 py-4 text-base font-semibold text-body">{row.clustered_prec}</td>
                        <td className="px-4 py-4 text-right text-base font-semibold tabular-nums text-body">
                          {row.registered_voters?.toLocaleString()}
                        </td>
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getStatusTextClass(row.validation_status)}`}>
                          {getStatusText(row.validation_status)}
                        </td>
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getTransmissionTextClass(row.transmission_status || 'No Data')}`}>
                          {getTransmissionText(row.transmission_status || 'No Data')}
                        </td>
                        <td className={`px-4 py-4 text-right text-base font-semibold ${getDiscrepancyTextClass(row.discrepancy || 'No Data')}`}>
                          {row.discrepancy || 'No Data'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {totalPages > 1 && (
        <Pagination
          page={page}
          totalPages={totalPages}
          onPageChange={setPage}
          disabled={loadingData}
        />
      )}
    </main>
  );
}
