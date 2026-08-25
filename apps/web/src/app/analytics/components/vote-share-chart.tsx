'use client';

import { useEffect, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie,
} from 'recharts';
import { VoteShareResponse } from '../types';
import { chartPalette, colors, pieChartPalette } from '@/design-tokens';

const PAGE_SIZE = 10;

type ChartType = 'bar' | 'pie';

interface VoteShareChartProps {
  data: VoteShareResponse | null;
  loading: boolean;
}

interface PageItem {
  id: string;
  value: number | 'ellipsis';
}

function getActiveSegmentClass(): string {
  return 'flex-1 rounded-input bg-primary text-sm font-semibold text-white';
}

function getInactiveSegmentClass(): string {
  return 'flex-1 rounded-input border border-border bg-surface text-sm font-semibold text-fieldValue hover:border-primary hover:text-primary';
}

function getActivePageButtonClass(): string {
  return 'flex h-[34px] w-[34px] items-center justify-center rounded-input bg-primary text-sm font-semibold text-white';
}

function getInactivePageButtonClass(): string {
  return 'flex h-[34px] w-[34px] items-center justify-center rounded-input bg-surface text-sm font-semibold text-primary';
}

// Windowed page list: first/last page always shown, current page with one
// neighbor on each side, "…" placeholders in between.
function buildPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => ({ id: `page-${i + 1}`, value: i + 1 }));
  }
  const items: PageItem[] = [{ id: 'page-1', value: 1 }];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push({ id: 'ellipsis-left', value: 'ellipsis' });
  for (let i = start; i <= end; i += 1) items.push({ id: `page-${i}`, value: i });
  if (end < total - 1) items.push({ id: 'ellipsis-right', value: 'ellipsis' });
  items.push({ id: `page-${total}`, value: total });
  return items;
}

function PageArrow({
  direction,
  disabled,
  onNavigate,
}: Readonly<{
  direction: 'prev' | 'next';
  disabled: boolean;
  onNavigate: () => void;
}>) {
  const isPrev = direction === 'prev';
  const label = isPrev ? 'Previous page' : 'Next page';
  return (
    <button
      type="button"
      onClick={onNavigate}
      disabled={disabled}
      aria-label={label}
      className="flex h-6 w-6 items-center justify-center text-primary transition-opacity disabled:cursor-not-allowed disabled:opacity-30"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="1.5" />
        <path
          d={isPrev ? 'M14 8l-4 4 4 4' : 'M10 8l4 4-4 4'}
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

function Spinner() {
  return (
    <div className="flex h-64 flex-col items-center justify-center gap-2 text-sm text-legend">
      <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none">
        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
      </svg>
      Loading...
    </div>
  );
}

function EmptyState() {
  return (
    <div className="flex h-64 items-center justify-center text-sm text-legend">
      Select a geography to view vote share
    </div>
  );
}

// Bullet-style legend row: color swatch + truncated name + votes + share %.
// Fixed-width numeric columns keep rows aligned; the name truncates so long
// candidate names can never blow out the card (issue #60).
function PieLegendRow({
  name,
  votes,
  percentage,
  fill,
}: Readonly<{
  name: string;
  votes: number;
  percentage: number;
  fill: string;
}>) {
  return (
    <li className="flex items-center gap-2 text-sm">
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: fill }}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate text-body" title={name}>
        {name}
      </span>
      <span className="w-16 shrink-0 text-right tabular-nums text-body">
        {votes.toLocaleString()}
      </span>
      <span className="w-11 shrink-0 text-right font-semibold tabular-nums text-title">
        {percentage.toFixed(1)}%
      </span>
    </li>
  );
}

export default function VoteShareChart({ data, loading }: Readonly<VoteShareChartProps>) {
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [data]);

  if (loading) return <Spinner />;
  if (!data || data.candidates.length === 0) return <EmptyState />;

  const totalCandidates = data.candidates.length;
  const totalPages = Math.max(1, Math.ceil(totalCandidates / PAGE_SIZE));
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageCandidates = data.candidates.slice(pageStart, pageStart + PAGE_SIZE);
  const pieData = pageCandidates.map((candidate, index) => ({
    ...candidate,
    // 10-color palette ÷ 10 slices per page ⇒ every slice on a page is unique
    fill: pieChartPalette[(pageStart + index) % pieChartPalette.length],
  }));

  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h3 className="text-[22px] font-bold leading-[30px] text-darkTitle">Performance Overview</h3>
        <span className="flex items-center gap-2 rounded-input bg-legendPillBg px-2.5 py-1">
          <span className="h-2 w-2 rounded-full bg-legendDot" aria-hidden="true" />
          <span className="text-xs font-semibold text-legendLabel">Contribution Score</span>
        </span>
      </div>
      <p className="mb-4 text-sm text-soft">
        {pageCandidates.length} out of {totalCandidates} positions shown
      </p>

      {/* Bar / Pie segmented toggle */}
      <fieldset
        className="mb-4 flex h-10 w-full rounded-card bg-surface p-1 sm:w-60"
        aria-label="Chart display"
      >
        {(['bar', 'pie'] as const).map(type => (
          <button
            key={type}
            type="button"
            onClick={() => setChartType(type)}
            aria-pressed={chartType === type}
            className={chartType === type ? getActiveSegmentClass() : getInactiveSegmentClass()}
          >
            {type === 'bar' ? 'Bar' : 'Pie'}
          </button>
        ))}
      </fieldset>

      {chartType === 'bar' ? (
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={pageCandidates} layout="vertical" margin={{ left: 20, right: 20 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" tick={{ fontSize: 11 }} />
              <YAxis
                dataKey="name"
                type="category"
                width={120}
                tick={{ fontSize: 10 }}
              />
              <Tooltip
                formatter={(value: any, _name: any, props: any) => [
                  `${typeof value === 'number' ? value.toLocaleString() : value} (${props.payload.percentage}%)`,
                  'Votes',
                ]}
              />
              <Bar dataKey="votes" fill={chartPalette[0]} radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : (
        /* Issue #60: bullet legend beside the pie (below on mobile) replaces
           leader-line labels that overlapped and clipped at small sizes. */
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="h-56 w-full sm:h-64 sm:w-1/2 lg:h-72">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={pieData}
                  dataKey="votes"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius="78%"
                  // White slice borders keep adjacent slices separable for
                  // low-vision and elderly users (issue #60 accessibility).
                  stroke={colors.surface}
                  strokeWidth={1.5}
                />
                <Tooltip
                  formatter={(value: any, _name: any, props: any) => [
                    `${typeof value === 'number' ? value.toLocaleString() : value} (${props.payload.percentage}%)`,
                    'Votes',
                  ]}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul
            className="w-full flex-1 space-y-1.5 sm:max-h-64 sm:overflow-y-auto lg:max-h-72"
            aria-label="Vote share legend"
          >
            {pieData.map(candidate => (
              <PieLegendRow
                key={candidate.name}
                name={candidate.name}
                votes={candidate.votes}
                percentage={candidate.percentage}
                fill={candidate.fill}
              />
            ))}
          </ul>
        </div>
      )}

      {totalPages > 1 && (
        <div className="mt-4 flex items-center justify-center gap-2">
          <PageArrow
            direction="prev"
            disabled={page === 1}
            onNavigate={() => setPage(prev => Math.max(1, prev - 1))}
          />
          {buildPageItems(page, totalPages).map(item => {
            if (typeof item.value !== 'number') {
              return (
                <span
                  key={item.id}
                  className="flex h-[34px] w-[34px] items-center justify-center text-sm text-body"
                >
                  …
                </span>
              );
            }
            const pageNumber = item.value;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setPage(pageNumber)}
                aria-current={pageNumber === page ? 'page' : undefined}
                className={pageNumber === page ? getActivePageButtonClass() : getInactivePageButtonClass()}
              >
                {pageNumber}
              </button>
            );
          })}
          <PageArrow
            direction="next"
            disabled={page === totalPages}
            onNavigate={() => setPage(prev => Math.min(totalPages, prev + 1))}
          />
        </div>
      )}
    </div>
  );
}
