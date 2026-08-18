'use client';

import { useState, useCallback, useRef, useEffect } from 'react';
import { SelectionPanel } from './components/selection-panel';
import { ResultsTable } from './components/results-table';
import { BreadcrumbNav } from './components/breadcrumb-nav';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API = getApiUrl();

interface ContestGroup {
  code: string;
  name: string;
  category: string;
  totalVotes: number;
  candidates: { rank: number; name: string; party: string; votes: number; percentage: number }[];
  totals: { votesCast: number; overVotes: number; underVotes: number };
}

interface ResultsData {
  level: string;
  filters: Record<string, string>;
  contests: ContestGroup[];
}

// Senator seats — "X out of 12 positions shown"
const POSITIONS = 12;

/** Title-case an ALL-CAPS string: "SENATOR OF PHILIPPINES" → "Senator of the Philippines"
 *  Lowercases articles/prepositions (of, the, and, for, etc.) unless they start the string. */
function titleCase(s: string): string {
  const small = new Set(['of', 'the', 'and', 'for', 'in', 'on', 'to', 'a', 'an']);
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export default function ResultsPage() {
  const [results, setResults] = useState<ResultsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  // C2: AbortController to cancel in-flight requests
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void fetch(`${API}/last-updated`)
      .then(res => res.ok ? res.json() as Promise<{ updatedAt: string } | null> : null)
      .then(data => {
        if (data?.updatedAt) {
          setLastUpdated(new Date(data.updatedAt).toLocaleString());
        }
      })
      .catch(() => {});
  }, []);

  const handleSelectionChange = useCallback(async (filters: Record<string, string>) => {
    // Cancel any in-flight request
    abortRef.current?.abort();
    const controller = new AbortController(); 
    abortRef.current = controller;

    setLoading(true);
    try {
      const params = new URLSearchParams(filters);
      const res = await fetch(`${API}/results?${params}`, { signal: controller.signal });
      if (!res.ok) throw new Error(`API error: ${res.status}`);
      const data: ResultsData = await res.json();
      if (!controller.signal.aborted) setResults(data);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      console.error('Failed to fetch results:', err);
      if (!controller.signal.aborted) setResults(null);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  const contests = results?.contests ?? [];
  const firstContest = contests.length > 0 ? contests[0] : null;
  const showEmptyState = !loading && contests.length === 0;

  return (
    // §6 layout: desktop page margins 128 (xl, the 1440px reference),
    // progressive margins below so the layout never crushes mid-width.
    // bg-bg keeps the results content area on the design page background.
    <main className="mx-auto w-full max-w-[1440px] bg-bg px-4 pb-8 pt-10 md:px-8 lg:px-16 xl:px-32">
      {/* Design: page title row — ExtraBold primary, "Data last updated" right-aligned
           (below on mobile). The 3px title/active-nav underline lives in the header. */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h1 className="text-[32px] font-extrabold leading-tight text-primary md:text-[40px] md:leading-[54px]">
          Election Results
        </h1>
        {lastUpdated && (
          <p className="text-[15px] font-medium text-body md:text-base">
            Data last updated: {lastUpdated}
          </p>
        )}
      </div>

      {/* §6 two-column layout: selection sidebar + results content */}
      <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[372px_minmax(0,1fr)]">
        <SelectionPanel onSelectionChange={handleSelectionChange} />

        <div>
          {showEmptyState ? (
            // Design: no-results empty state — heading + centered card
            <div className="mt-6">
              <h2 className="text-[32px] font-bold leading-tight text-primary">
                Can&apos;t View Election Results
              </h2>
              <div className="mx-auto mt-4 flex max-w-[788px] flex-col items-center rounded-card border border-border bg-surface p-8 text-center shadow-card">
                <p className="text-[28px] font-bold text-title">
                  No results found!
                </p>
                <p className="mt-2 text-lg text-body">
                  Select a contest to view results.
                </p>
              </div>
            </div>
          ) : (
            <>
              {/* m3: Keep stale results visible while loading (no flash).
                  ContestTable renders subtitle + heading card + table card per contest. */}
              <ResultsTable
                contests={contests}
                loading={loading}
                positions={POSITIONS}
              />
            </>
          )}
        </div>
      </div>
    </main>
  );
}
