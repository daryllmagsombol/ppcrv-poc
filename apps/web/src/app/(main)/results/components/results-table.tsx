'use client';

import { useState } from 'react';

interface Candidate {
  rank: number;
  name: string;
  party: string;
  votes: number;
  percentage: number;
}

interface ContestGroup {
  code: string;
  name: string;
  category: string;
  totalVotes: number;
  candidates: Candidate[];
  totals: { votesCast: number; overVotes: number; underVotes: number };
}

interface ResultsTableProps {
  contests: ContestGroup[];
  loading?: boolean;
  positions?: number;
}

const ROWS_PER_PAGE = 10;

/** Title-case an ALL-CAPS string: "SENATOR OF PHILIPPINES" → "Senator of the Philippines"
 *  Lowercases articles/prepositions (of, the, and, etc.) unless they start the
 *  string, and inserts "the" before "Philippines" (design copy). */
function titleCase(s: string): string {
  const small = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'to', 'a', 'an']);
  const words = s
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)));
  return words
    .map((w) => (w === 'Philippines' ? 'the Philippines' : w))
    .join(' ');
}

interface PageItem {
  key: string;
  label: number | '…';
}

// "Showing 1–10 of 66" summary label, derived from the first/last rank on the
// current page and the total row count. Single-row pages collapse to "Showing 5 of 66".
function getShownRangeLabel(start: number | undefined, end: number | undefined, total: number): string {
  if (start == null || end == null) return `Showing 0 of ${total}`;
  if (start === end) return `Showing ${start} of ${total}`;
  return `Showing ${start}\u2013${end} of ${total}`;
}

// Page pill window: first, current ± 1, ellipsis, last.
function getPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => ({
      key: `page-${i + 1}`,
      label: i + 1,
    }));
  }
  const items: PageItem[] = [{ key: 'page-1', label: 1 }];
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  if (start > 2) items.push({ key: 'ellipsis-start', label: '…' });
  for (let i = start; i <= end; i += 1) items.push({ key: `page-${i}`, label: i });
  if (end < total - 1) items.push({ key: 'ellipsis-end', label: '…' });
  items.push({ key: `page-${total}`, label: total });
  return items;
}

function ArrowCircle({ direction }: Readonly<{ direction: 'prev' | 'next' }>) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="block"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.5" />
      {direction === 'next' ? (
        <path
          d="m9 8 4 4-4 4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : (
        <path
          d="m15 8-4 4 4 4"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function ContestTable({ contest, positions }: Readonly<{ contest: ContestGroup; positions?: number }>) {
  // Client-side pagination: slice candidates per page, reset on contest change
  // (the table remounts because it is keyed by contest.code).
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(contest.candidates.length / ROWS_PER_PAGE));
  // Guard against stale page state after a data refresh shrinks the list.
  const safePage = Math.min(page, totalPages);
  const start = (safePage - 1) * ROWS_PER_PAGE;
  const pageCandidates = contest.candidates.slice(start, start + ROWS_PER_PAGE);
  const totalCandidates = contest.candidates.length;
  const pageStartRank = pageCandidates[0]?.rank;
  const pageEndRank = pageCandidates.at(-1)?.rank;

  return (
    // content-visibility skips layout/paint of off-screen tables, keeping the
    // loading re-render of large contest lists cheap.
    <div className="flex flex-col [content-visibility:auto] [contain-intrinsic-size:auto_480px]">
      {/* Subtitle outside the card — "National - " prefix only on the national
           contest (Senator); other contests keep the header without it. */}
      <h2 className="text-[32px] font-bold text-primary mb-4 text-center md:text-left">
        {contest.category === 'Senator'
          ? `National - ${titleCase(contest.name)}`
          : titleCase(contest.name)}
      </h2>

      <div className="mb-4 md:flex md:items-center md:justify-between">
        <h3 className="text-[18px] font-bold text-title text-center md:text-left">
          {contest.category} Candidate List
        </h3>
        <p className="mt-1 text-center text-[14px] text-title md:mt-0 md:text-right">
          {getShownRangeLabel(pageStartRank, pageEndRank, totalCandidates)}
        </p>
      </div>

      {/* Table card */}
      <div className="mb-[15px] overflow-x-auto overscroll-x-contain rounded-card border border-border bg-surface shadow-card">
        <table className="w-full lg:min-w-0">
          <thead>
            <tr className="bg-primary text-left text-base font-medium text-surface">
              {/* Mobile: 3 columns */}
              <th className="px-4 py-4 text-[16px] font-medium md:hidden">Rank</th>
              <th className="px-4 py-4 text-center text-[16px] font-medium md:hidden">Party</th>
              <th className="px-4 py-4 text-right text-[16px] font-medium md:hidden">Votes</th>
              {/* Web: 5 columns */}
              <th className="hidden px-4 py-4 sm:px-6 md:table-cell">Rank</th>
              <th className="hidden px-4 py-4 sm:px-6 md:table-cell">Candidate</th>
              <th className="hidden px-4 py-4 sm:px-6 md:table-cell">Party</th>
              <th className="hidden px-4 py-4 text-right sm:px-6 md:table-cell">Votes</th>
              <th className="hidden px-4 py-4 text-right sm:px-6 md:table-cell">%</th>
            </tr>
          </thead>
          <tbody>
            {pageCandidates.map((c) => (
              // m8: Use unique key (code + rank + name) instead of rank-only
              <tr
                key={`${contest.code}-${c.rank}-${c.name}`}
                className="border-b border-divider even:bg-zebra md:h-[73px]"
              >
                {/* Mobile: Rank + Name side by side */}
                <td className="px-4 py-4 text-left md:hidden">
                  <span className="font-bold text-[16px] text-primary">{c.rank}</span>
                  <span className="ml-2 font-bold text-[16px] text-primary">{c.name}</span>
                </td>
                {/* Mobile: Party center */}
                <td className="px-4 py-4 text-center md:hidden">
                  <span className="font-semibold text-[16px] text-body">{c.party}</span>
                </td>
                {/* Mobile: Votes + Percentage stacked right */}
                <td className="px-4 py-4 text-right md:hidden">
                  <div className="font-bold text-[16px] text-primary">{c.votes.toLocaleString()}</div>
                  <div className="mt-1 font-semibold text-[16px] text-body">{c.percentage}%</div>
                </td>
                {/* Web: original 5 columns */}
                <td className="hidden px-4 text-base font-semibold tabular-nums text-body sm:px-6 md:table-cell">{c.rank}</td>
                <td className="hidden px-4 text-base font-semibold text-body sm:px-6 md:table-cell">{c.name}</td>
                <td className="hidden px-4 text-base font-semibold text-body sm:px-6 md:table-cell">{c.party}</td>
                <td className="hidden px-4 text-right text-base font-semibold tabular-nums text-body sm:px-6 md:table-cell">{c.votes.toLocaleString()}</td>
                <td className="hidden px-4 text-right text-base font-semibold tabular-nums text-body sm:px-6 md:table-cell">{c.percentage}%</td>
              </tr>
            ))}
          </tbody>
        </table>

        {/* Design: pagination footer inside the card — prev/next circle arrows,
            34×34 page pills (active fill primary), ellipsis placeholder. */}
        <div className="flex flex-wrap items-center justify-center gap-2 border-t border-divider px-4 py-4">
          <button
            type="button"
            onClick={() => setPage(Math.max(1, safePage - 1))}
            disabled={safePage <= 1}
            aria-label="Previous page"
            className="text-primary transition-opacity hover:opacity-70 disabled:opacity-40"
          >
            <ArrowCircle direction="prev" />
          </button>

          {getPageItems(safePage, totalPages).map((item) => {
            if (item.label === '…') {
              return (
                <span key={item.key} className="w-[34px] text-center text-base text-body">
                  …
                </span>
              );
            }
            const pageNumber = item.label;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => setPage(pageNumber)}
                aria-label={`Page ${pageNumber}`}
                aria-current={pageNumber === safePage ? 'page' : undefined}
                className={`h-[34px] w-[34px] rounded-md border text-sm font-semibold transition-opacity hover:opacity-80 ${
                  pageNumber === safePage
                    ? 'border-primary bg-primary text-white'
                    : 'border-primary bg-surface text-primary'
                }`}
              >
                {pageNumber}
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setPage(Math.min(totalPages, safePage + 1))}
            disabled={safePage >= totalPages}
            aria-label="Next page"
            className="text-primary transition-opacity hover:opacity-70 disabled:opacity-40"
          >
            <ArrowCircle direction="next" />
          </button>
        </div>
      </div>
      <div className="mb-6 text-center text-[18px] text-title md:text-right">
        Total votes: {contest.totalVotes.toLocaleString()}
      </div>
      <div className="border-t-[0.5px] border-border mb-6" />
    </div>
  );
}

export function ResultsTable({ contests, loading, positions }: Readonly<ResultsTableProps>) {
  // m4: Loading overlay instead of replacing the table (no layout jump)
  if (loading && contests.length > 0) {
    return (
      <div className="relative mt-6">
        <div className="absolute inset-0 z-10 flex items-start justify-center bg-surface/60 pt-12">
          <div className="rounded-card bg-primary px-4 py-2 text-xs font-semibold text-surface shadow-card">
            Updating results...
          </div>
        </div>
        <div className="opacity-50">
          {contests.map((contest) => (
            <ContestTable key={contest.code} contest={contest} positions={positions} />
          ))}
        </div>
      </div>
    );
  }

  if (loading) {
    // First load (nothing to show yet): centered spinner + label inside card styling.
    return (
      <div className="mt-6 flex flex-col items-center justify-center gap-3 rounded-card border border-border bg-surface p-8 text-center shadow-card">
        <svg className="h-8 w-8 animate-spin text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
        </svg>
        <p className="text-sm font-medium text-body">Loading results...</p>
      </div>
    );
  }

  if (contests.length === 0) {
    // Empty state ("Can't View Election Results") is rendered by the page.
    return null;
  }

  return (
    <div>
      {contests.map((contest) => (
        <ContestTable key={contest.code} contest={contest} positions={positions} />
      ))}
    </div>
  );
}
