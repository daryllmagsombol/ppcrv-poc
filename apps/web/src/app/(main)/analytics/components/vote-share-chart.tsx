'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, LabelList,
} from 'recharts';
import { VoteShareCandidate, VoteShareResponse } from '../types';
import { colors, piePalette, PIE_OTHERS_COLOR } from '@/design-tokens';

const PAGE_SIZE = 20;
const PIE_TOP_N = 5;

type ChartType = 'bar' | 'pie';

interface VoteShareChartProps {
  data: VoteShareResponse | null;
  loading: boolean;
  /** Max candidates shown in pie chart before grouping into "Others". Default 12. */
  pieTopN?: number;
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
      Select a location to view vote share graph
    </div>
  );
}

const BAR_COLORS_RANKED = [
  'rgb(30 95 180)',
  'rgb(55 130 210)',
  'rgb(98 178 253)',
];
const BAR_COLOR_DEFAULT = 'rgb(150 190 230)';

function getBarColor(index: number): string {
  if (index < BAR_COLORS_RANKED.length) return BAR_COLORS_RANKED[index];
  return BAR_COLOR_DEFAULT;
}

export default function VoteShareChart({ data, loading, pieTopN = PIE_TOP_N }: Readonly<VoteShareChartProps>) {
  const [chartType, setChartType] = useState<ChartType>('bar');
  const [page, setPage] = useState(1);
  const [showLabels, setShowLabels] = useState(true);

  useEffect(() => {
    setPage(1);
  }, [data]);

  const pieData = useMemo(() => {
    if (!data || data.candidates.length === 0) return [];
    const sorted = [...data.candidates].sort((a, b) => b.votes - a.votes);
    const top = sorted.slice(0, pieTopN);
    const rest = sorted.slice(pieTopN);
    const othersVotes = rest.reduce((sum, c) => sum + c.votes, 0);
    const items: { name: string; votes: number; fill: string; percentage: number }[] = [];
    top.forEach((c, i) => {
      items.push({
        name: c.name,
        votes: c.votes,
        fill: piePalette[i % piePalette.length],
        percentage: c.percentage,
      });
    });
    if (rest.length > 0 && othersVotes > 0) {
      const totalVotes = data.candidates.reduce((s, c) => s + c.votes, 0);
      items.push({
        name: `Others (${rest.length})`,
        votes: othersVotes,
        fill: PIE_OTHERS_COLOR,
        percentage: totalVotes > 0 ? Math.round((othersVotes / totalVotes) * 1000) / 10 : 0,
      });
    }
    return items;
  }, [data, pieTopN]);

  if (loading) return <Spinner />;
  if (!data || data.candidates.length === 0) return <EmptyState />;

  const totalCandidates = data.candidates.length;
  const totalPages = Math.max(1, Math.ceil(totalCandidates / PAGE_SIZE));
  const pageStart = (page - 1) * PAGE_SIZE;
  const pageCandidates = data.candidates.slice(pageStart, pageStart + PAGE_SIZE);

  return (
    <div>
      {/* Bar / Pie segmented toggle */}
      <fieldset
        className="mb-6 flex h-10 w-full gap-2 rounded-card bg-surface p-1"
        aria-label="Chart display"
      >
        {(['bar', 'pie'] as const).map((type) => (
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

      {chartType === 'bar' && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm text-soft">
              {pageCandidates.length === totalCandidates
                ? 'All candidates are shown'
                : `${pageCandidates.length} out of ${totalCandidates} candidates shown`}
            </p>
            <label className="flex items-center gap-2 text-sm text-soft select-none">
              <input
                type="checkbox"
                checked={showLabels}
                onChange={(e) => setShowLabels(e.target.checked)}
                className="h-4 w-4 rounded border-border text-primary accent-primary"
              />
              Show vote counts
            </label>
          </div>
          <div className="h-80 [&_*]:outline-none">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={pageCandidates} layout="vertical" margin={{ left: 0, right: 20 }}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis type="number" tick={{ fontSize: 11 }} />
                <YAxis
                  dataKey="name"
                  type="category"
                  width={160}
                  tick={{ fontSize: 10 }}
                />
                <Tooltip
                  formatter={(value, _name, props) => [
                    `${Number(value).toLocaleString()} (${(props.payload as VoteShareCandidate).percentage}%)`,
                    'Votes',
                  ]}
                />
                <Bar dataKey="votes" barSize={16} radius={[0, 4, 4, 0]}>
                  {pageCandidates.map((_entry, index) => (
                    <Cell key={`cell-${pageStart + index}`} fill={getBarColor(pageStart + index)} />
                  ))}
                  {showLabels && (
                    <LabelList
                      dataKey="votes"
                      position="right"
                      formatter={(value) => Number(value).toLocaleString()}
                      style={{ fontSize: 11, fill: colors.body }}
                    />
                  )}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          {totalPages > 1 && (
            <div className="mt-6 flex items-center justify-center gap-2">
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
        </>
      )}

      {chartType === 'pie' && (
        <div className="h-96 [&_*]:outline-none">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={pieData}
                dataKey="votes"
                nameKey="name"
                cx="50%"
                cy="50%"
                outerRadius={110}
                label={({ name, percent }) => `${name ?? ''} ${((percent ?? 0) * 100).toFixed(0)}%`}
                labelLine={true}
              >
                {pieData.map((entry, index) => (
                  <Cell key={`pie-${index}`} fill={entry.fill} />
                ))}
              </Pie>
              <Tooltip
                formatter={(value, _name, props) => [
                  `${Number(value).toLocaleString()} (${(props.payload as { percentage: number }).percentage}%)`,
                  'Votes',
                ]}
              />
            </PieChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
