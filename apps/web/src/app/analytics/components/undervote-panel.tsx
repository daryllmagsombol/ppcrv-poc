'use client';

import { UndervoteResponse } from '../types';

interface UndervotePanelProps {
  data: UndervoteResponse | null;
  loading: boolean;
}

interface StatCardData {
  key: string;
  label: string;
  value: string;
  valueColor: string;
  sub?: string;
  subColor?: string;
}

function formatNum(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toLocaleString();
}

function formatPct(n: number): string {
  const rounded = Math.round(n * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

function computeEfficiency(data: UndervoteResponse): string {
  const effectiveVotes = data.totalVotes - data.totalUndervotes;
  if (effectiveVotes <= 0) return 'N/A';
  return `${(data.totalVotes / effectiveVotes).toFixed(1)}x`;
}

function computeCombinedRate(data: UndervoteResponse): string {
  if (data.totalVotes <= 0) return 'N/A';
  const rate = ((data.totalUndervotes + data.totalOvervotes) / data.totalVotes) * 100;
  return formatPct(rate);
}

function buildStats(data: UndervoteResponse): StatCardData[] {
  return [
    { key: 'total-votes', label: 'Total Votes Cast', value: formatNum(data.totalVotes), valueColor: 'text-title' },
    {
      key: 'under-votes',
      label: 'Under Votes',
      value: formatNum(data.totalUndervotes),
      valueColor: 'text-overvote',
      sub: formatPct(data.undervoteRate),
      subColor: 'text-overvote',
    },
    {
      key: 'over-votes',
      label: 'Over Votes',
      value: formatNum(data.totalOvervotes),
      valueColor: 'text-alert',
      sub: formatPct(data.overvoteRate),
      subColor: 'text-alert',
    },
    { key: 'vote-efficiency', label: 'Vote Efficiency', value: computeEfficiency(data), valueColor: 'text-efficiency' },
    { key: 'combined-rate', label: 'Combined Rate', value: computeCombinedRate(data), valueColor: 'text-combined' },
  ];
}

function StatCard({ stat }: Readonly<{ stat: StatCardData }>) {
  return (
    <div className="rounded-card bg-statBg px-4 py-4 text-center">
      <div className={`text-[36px] font-bold leading-[44px] ${stat.valueColor}`}>{stat.value}</div>
      <div className="mt-1 text-sm font-medium text-soft">{stat.label}</div>
      {stat.sub && (
        <div className={`text-sm font-semibold ${stat.subColor}`}>{stat.sub}</div>
      )}
    </div>
  );
}

export default function UndervotePanel({ data, loading }: Readonly<UndervotePanelProps>) {
  if (loading) {
    return (
      <div className="flex h-32 flex-col items-center justify-center gap-2 text-sm text-legend">
        <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
        Loading...
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex h-32 items-center justify-center text-sm text-legend">
        Select a geography to view undervote analysis
      </div>
    );
  }

  const stats = buildStats(data);

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
      {stats.map(stat => (
        <StatCard key={stat.key} stat={stat} />
      ))}
    </div>
  );
}
