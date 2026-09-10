'use client';

import { useEffect, useState } from 'react';
import {
  CityStatus,
  GeoSelection,
  ProvinceStatus,
  RegionStatus,
} from '../types';
import { getRateColor } from '../rate-color';
import { cityCacheKey } from '../hooks/use-analytics';

interface GeoTreeProps {
  regions: RegionStatus[];
  provincesByRegion: Record<string, ProvinceStatus[]>;
  citiesByParent: Record<string, CityStatus[]>;
  loadingProvinces: Record<string, boolean>;
  loadingCities: Record<string, boolean>;
  geoSelection: GeoSelection;
  /** Chevron toggle — expand/collapse WITHOUT changing the chart scope. */
  onExpandRegion: (region: string) => void;
  onExpandProvince: (region: string, province: string) => void;
  /** Row click — make this node the active scope (charts update). */
  onSelectRegion: (region: string) => void;
  onSelectProvince: (region: string, province: string) => void;
  onSelectCity: (region: string, province: string, city: string) => void;
}

/** Expansion-set keys (local UI state only — data caches use raw names). */
function regionKey(region: string): string {
  return `reg:${region}`;
}

function provinceKey(region: string, province: string): string {
  return `prv:${cityCacheKey(region, province)}`;
}

/** Completion % pill, colored with the same scale as the choropleth. */
function RatePill({ rate }: Readonly<{ rate: number }>) {
  const { solid, tinted } = getRateColor(rate);
  return (
    <span
      className="shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums"
      style={{ backgroundColor: tinted, color: solid }}
    >
      {rate}%
    </span>
  );
}

function BranchSpinner() {
  return (
    <svg className="h-3.5 w-3.5 shrink-0 animate-spin text-legend" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
    </svg>
  );
}

function Chevron({ open }: Readonly<{ open: boolean }>) {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`h-3.5 w-3.5 shrink-0 text-body transition-transform ${open ? 'rotate-90' : ''}`}
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/**
 * Unclickable placeholder row rendered as a child branch when a node is
 * loading its children or has none (e.g. "No city/municipality data").
 */
function BranchMessage({
  label,
  depth,
}: Readonly<{ label: string; depth: number }>) {
  return (
    <div
      aria-live="polite"
      className="flex items-center py-1.5 text-xs italic text-legend"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center" aria-hidden="true">
        ·
      </span>
      <span className="truncate">{label}</span>
    </div>
  );
}

interface TreeNodeProps {
  name: string;
  rate: number;
  depth: number;
  active: boolean;
  expanded: boolean;
  loadingChildren: boolean;
  hasChildren: boolean;
  /** Expanded + not loading + no child entries → unclickable "no data" row. */
  showEmptyBranch: boolean;
  emptyLabel: string;
  loadingLabel: string;
  onToggle: () => void;
  onSelect: () => void;
  /** breadcrumbs-style collapsed-path node — chevron shown but not clickable. */
  disableToggle?: boolean;
  children?: React.ReactNode;
  /** Children to show when collapsed — the active path remains visible. */
  collapsedChildren?: React.ReactNode;
}

/**
 * One tree row + its indented children block.
 * Row click = select as scope (and expand); chevron = expand/collapse only,
 * so browsing the hierarchy never fires chart refetches.
 */
function TreeNode({
  name,
  rate,
  depth,
  active,
  expanded,
  loadingChildren,
  hasChildren,
  showEmptyBranch,
  emptyLabel,
  loadingLabel,
  onToggle,
  onSelect,
  disableToggle,
  children,
  collapsedChildren,
}: Readonly<TreeNodeProps>) {
  return (
    <li>
      <div
        className={`group flex w-full items-center gap-1 rounded-input pr-1 transition-colors ${
          active ? 'bg-primary/10' : 'hover:bg-primary/5'
        }`}
      >
        {/* Toggle zone: chevron for branch nodes, spacer for leaves */}
        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            disabled={loadingChildren || disableToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} ${name}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-title hover:bg-zebra disabled:opacity-50 disabled:hover:bg-transparent"
          >
            {loadingChildren ? <BranchSpinner /> : <Chevron open={expanded} />}
          </button>
        ) : (
          <span className="w-7 shrink-0" aria-hidden="true" />
        )}

        <button
          type="button"
          onClick={onSelect}
          aria-current={active ? 'true' : undefined}
          className="flex min-w-0 flex-1 items-center gap-3 py-2 text-left"
        >
          <span
            className={`truncate text-sm ${
              active ? 'font-bold text-primary' : 'font-medium text-title'
            }`}
          >
            {name}
          </span>
          <span className="ml-auto flex shrink-0 items-center">
            <RatePill rate={rate} />
          </span>
        </button>
      </div>

      {hasChildren && expanded && (
        <div className="border-l border-divider" style={{ marginLeft: 13 }}>
          {loadingChildren ? (
            <BranchMessage label={loadingLabel} depth={depth + 1} />
          ) : showEmptyBranch ? (
            <BranchMessage label={emptyLabel} depth={depth + 1} />
          ) : (
            <ul>{children}</ul>
          )}
        </div>
      )}
      {hasChildren && !expanded && collapsedChildren && (
        <div className="border-l border-divider" style={{ marginLeft: 13 }}>
          <ul>{collapsedChildren}</ul>
        </div>
      )}
    </li>
  );
}

export default function GeoTree({
  regions,
  provincesByRegion,
  citiesByParent,
  loadingProvinces,
  loadingCities,
  geoSelection,
  onExpandRegion,
  onExpandProvince,
  onSelectRegion,
  onSelectProvince,
  onSelectCity,
}: Readonly<GeoTreeProps>) {
  // Expansion state is purely presentational (which branches are open);
  // data caching/loading lives in the hook.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // Selections made outside the tree (initial BARMM pre-select, breadcrumb
  // jumps) expand the matching path so the active branch is visible.
  useEffect(() => {
    if (!geoSelection.region) return;
    setExpanded(prev => {
      const next = new Set(prev).add(regionKey(geoSelection.region as string));
      if (geoSelection.province) {
        next.add(provinceKey(geoSelection.region as string, geoSelection.province));
      }
      return next.size === prev.size ? prev : next;
    });
  }, [geoSelection]);

  function toggle(key: string): void {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  function handleToggleRegion(region: string): void {
    const key = regionKey(region);
    const willOpen = !expanded.has(key);
    toggle(key);
    if (willOpen) onExpandRegion(region);
  }

  function handleSelectRegion(region: string): void {
    setExpanded(prev => new Set(prev).add(regionKey(region)));
    onSelectRegion(region);
  }

  function handleToggleProvince(region: string, province: string): void {
    const key = provinceKey(region, province);
    const willOpen = !expanded.has(key);
    toggle(key);
    if (willOpen) onExpandProvince(region, province);
  }

  function handleSelectProvince(region: string, province: string): void {
    setExpanded(prev => new Set(prev).add(provinceKey(region, province)));
    onSelectProvince(region, province);
  }

  if (regions.length === 0) {
    return (
      <p className="py-4 text-center text-sm text-legend">No regions loaded</p>
    );
  }

  return (
    <div>
      <p className="mb-2 text-xs font-medium text-body">
        Click a name to view it in the charts · click the arrow to browse deeper
      </p>
      <ul aria-label="Geography drill-down">
        {regions.map(r => {
          const provinces = provincesByRegion[r.name];
          const provincesLoading = Boolean(loadingProvinces[r.name]);
          const provincesUnavailable =
            !provincesLoading &&
            (!Array.isArray(provinces) || provinces.length === 0);

          // Collapsed path: show active province + city when region is collapsed
          const isActiveRegion = geoSelection.region === r.name;
          const activeProvince = isActiveRegion && geoSelection.province
            ? (provinces ?? []).find(p => p.name === geoSelection.province)
            : undefined;

          let regionCollapsedChildren: React.ReactNode;
          if (activeProvince) {
            const pCacheKey = cityCacheKey(r.name, activeProvince.name);
            const cities = citiesByParent[pCacheKey];
            const activeCity = geoSelection.city && cities
              ? cities.find(c => c.name === geoSelection.city)
              : undefined;

            regionCollapsedChildren = (
              <TreeNode
                key={activeProvince.name}
                name={activeProvince.name}
                rate={activeProvince.completionRate}
                depth={1}
                active
                expanded={false}
                loadingChildren={false}
                hasChildren={!!geoSelection.city}
                showEmptyBranch={false}
                emptyLabel=""
                loadingLabel=""
                onToggle={() => {}}
                onSelect={() => onSelectProvince(r.name, activeProvince.name)}
                disableToggle
                collapsedChildren={activeCity ? (
                  <TreeNode
                    key={activeCity.name}
                    name={activeCity.name}
                    rate={activeCity.completionRate}
                    depth={2}
                    active
                    expanded={false}
                    loadingChildren={false}
                    hasChildren={false}
                    showEmptyBranch={false}
                    emptyLabel=""
                    loadingLabel=""
                    onToggle={() => {}}
                    onSelect={() => onSelectCity(r.name, activeProvince.name, activeCity.name)}
                  />
                ) : undefined}
              />
            );
          }

          return (
            <TreeNode
              key={r.name}
              name={r.name}
              rate={r.completionRate}
              depth={0}
              active={geoSelection.level !== 'national' && geoSelection.region === r.name}
              expanded={expanded.has(regionKey(r.name))}
              loadingChildren={provincesLoading}
              hasChildren
              showEmptyBranch={provincesUnavailable}
              emptyLabel="No province data available"
              loadingLabel="Loading provinces…"
              onToggle={() => handleToggleRegion(r.name)}
              onSelect={() => handleSelectRegion(r.name)}
              collapsedChildren={regionCollapsedChildren}
            >
              {(provinces ?? []).map(p => {
                // Data caches are keyed by the plain `region/province` key —
                // the prefixed provinceKey above is ONLY for the expansion set.
                const cacheKey = cityCacheKey(r.name, p.name);
                const cities = citiesByParent[cacheKey];
                const citiesLoading = Boolean(loadingCities[cacheKey]);
                const citiesUnavailable =
                  !citiesLoading &&
                  (!Array.isArray(cities) || cities.length === 0);
                const pKey = provinceKey(r.name, p.name);
                const provinceActive =
                  (geoSelection.level === 'province' || geoSelection.level === 'city') &&
                  geoSelection.region === r.name &&
                  geoSelection.province === p.name;

                // Collapsed path: show active city when province is collapsed
                const activeCity = provinceActive && geoSelection.city && cities
                  ? cities.find(c => c.name === geoSelection.city)
                  : undefined;

                return (
                  <TreeNode
                    key={p.name}
                    name={p.name}
                    rate={p.completionRate}
                    depth={1}
                    active={provinceActive}
                    expanded={expanded.has(pKey)}
                    loadingChildren={citiesLoading}
                    hasChildren
                    showEmptyBranch={citiesUnavailable}
                    emptyLabel="No city/municipality data available"
                    loadingLabel="Loading cities & municipalities…"
                    onToggle={() => handleToggleProvince(r.name, p.name)}
                    onSelect={() => handleSelectProvince(r.name, p.name)}
                    collapsedChildren={activeCity ? (
                      <TreeNode
                        key={activeCity.name}
                        name={activeCity.name}
                        rate={activeCity.completionRate}
                        depth={2}
                        active
                        expanded={false}
                        loadingChildren={false}
                        hasChildren={false}
                        showEmptyBranch={false}
                        emptyLabel=""
                        loadingLabel=""
                        onToggle={() => {}}
                        onSelect={() => onSelectCity(r.name, p.name, activeCity.name)}
                      />
                    ) : undefined}
                  >
                    {(cities ?? []).map(c => (
                      <TreeNode
                        key={c.name}
                        name={c.name}
                        rate={c.completionRate}
                        depth={2}
                        active={
                          geoSelection.level === 'city' &&
                          geoSelection.region === r.name &&
                          geoSelection.province === p.name &&
                          geoSelection.city === c.name
                        }
                        expanded={false}
                        loadingChildren={false}
                        hasChildren={false}
                        showEmptyBranch={false}
                        emptyLabel=""
                        loadingLabel=""
                        onToggle={() => {}}
                        onSelect={() => onSelectCity(r.name, p.name, c.name)}
                      />
                    ))}
                  </TreeNode>
                );
              })}
            </TreeNode>
          );
        })}
      </ul>
    </div>
  );
}
