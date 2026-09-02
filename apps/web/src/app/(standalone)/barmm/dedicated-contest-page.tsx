'use client';

import { useState, useEffect, useRef, useCallback } from 'react';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API = getApiUrl();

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

interface ResultsData {
  level: string;
  contests: ContestGroup[];
}

interface DedicatedContestPageProps {
  contestCode: string;
  displayTitle: string;
}

function formatVotes(n: number): string {
  return n.toLocaleString('en-PH');
}

function CandidateCard({ candidate }: Readonly<{ candidate: Candidate }>) {
  return (
    <div className="flex h-[108px] min-h-[108px] w-full rounded-lg border border-[#E9E9E9] bg-[#F9FAFB]">
      <div className="flex w-[52px] shrink-0 items-center justify-center text-[32px] font-extrabold text-[#00A1E4]">
        {candidate.rank}
      </div>
      <div className="h-[74px] w-[2px] shrink-0 self-center rounded-full bg-[#B0B0B0]" />
      <div className="flex flex-1 flex-col justify-between overflow-hidden py-[17px] pl-4 pr-4">
        <span className="truncate text-[16px] font-semibold uppercase leading-[16px] text-[#1E293B]">
          {candidate.name}
        </span>
        <div className="flex items-baseline justify-between">
          <div>
            <span className="text-[24px] font-extrabold leading-[24px] text-[#1E293B]">
              {formatVotes(candidate.votes)}
            </span>
            <span className="ml-1 text-[16px] font-medium leading-[16px] text-[#64748B]">
              Votes
            </span>
          </div>
          <span className="shrink-0 pr-4 text-[24px] font-extrabold leading-[24px] text-[#0284C7]">
            {candidate.percentage.toFixed(1)}%
          </span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-md bg-[#0284C7]/15">
          <div
            className="h-full rounded-md bg-[#0284C7] transition-all duration-300"
            style={{ width: `${Math.min(candidate.percentage, 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
}

export default function DedicatedContestPage({
  contestCode,
  displayTitle,
}: Readonly<DedicatedContestPageProps>) {
  const [contest, setContest] = useState<ContestGroup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [useTwoColumns, setUseTwoColumns] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastVersionRef = useRef<number | null>(null);
  const lastPushAtRef = useRef<number>(0);

  useEffect(() => {
    function evaluateColumns() {
      const candidateCount = contest?.candidates.length ?? 0;
      if (candidateCount === 0) {
        setUseTwoColumns(false);
        return;
      }
      const singleColHeight = candidateCount * 120;
      const availableHeight = window.innerHeight - 200;
      setUseTwoColumns(singleColHeight > availableHeight);
    }

    evaluateColumns();
    window.addEventListener('resize', evaluateColumns);
    return () => window.removeEventListener('resize', evaluateColumns);
  }, [contest?.candidates.length]);

  const fetchData = useCallback(async (opts?: { force?: boolean }) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await fetch(`${API}/results?level=national`, {
        signal: controller.signal,
        cache: opts?.force ? 'reload' : 'default',
      });
      if (!res.ok) throw new Error(`API error: ${res.status}`);
      const data: ResultsData = await res.json();
      if (!controller.signal.aborted) {
        const found = data.contests.find((c) => c.code === contestCode);
        setContest(found ?? null);
        setError(null);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (!controller.signal.aborted) {
        setError('Failed to load results. Please try again later.');
        setContest(null);
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [contestCode]);

  const fetchLastUpdated = useCallback(async (opts?: { force?: boolean }) => {
    try {
      const res = await fetch(`${API}/last-updated`, {
        cache: opts?.force ? 'reload' : 'default',
      });
      if (!res.ok) return;
      const data = (await res.json()) as { updatedAt: string } | null;
      if (data?.updatedAt) {
        setLastUpdated(new Date(data.updatedAt).toLocaleString());
      }
    } catch {
      // Non-critical metadata; ignore fetch failures.
    }
  }, []);

  useEffect(() => {
    void fetchData();
    void fetchLastUpdated();

    const startFallback = () => {
      if (intervalRef.current) return;
      intervalRef.current = setInterval(() => void fetchData(), 30000);
    };
    const stopFallback = () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };

    const es = new EventSource(`${API}/events/results`);

    es.addEventListener('results', (ev) => {
      stopFallback();
      lastPushAtRef.current = Date.now();
      try {
        const data = JSON.parse((ev as MessageEvent).data as string) as {
          version: number | null;
        };
        if (data.version === null || data.version === lastVersionRef.current) return;
        lastVersionRef.current = data.version;
        // force: bypass the HTTP cache so a push always yields a full 200 —
        // a conditional revalidation (304) would keep showing the previous run.
        void fetchData({ force: true });
        void fetchLastUpdated({ force: true });
      } catch {
        // Malformed payload — rely on the safety net below.
      }
    });

    // EventSource auto-reconnects: while down we poll, on recovery we stop.
    es.onerror = startFallback;
    es.onopen = stopFallback;

    // Safety net for the connected-but-silent case (e.g. API has no Redis):
    // if no push for 5 minutes, poll every 30 s again until the next event.
    const safetyNet = setInterval(() => {
      if (Date.now() - lastPushAtRef.current > 300000) startFallback();
    }, 60000);

    return () => {
      abortRef.current?.abort();
      es.close();
      stopFallback();
      clearInterval(safetyNet);
    };
  }, [fetchData, fetchLastUpdated]);

  return (
    <main className="min-h-screen bg-bg">
      {/* Simplified top bar — PPCRV logo only, no nav */}
      <div className="sticky top-0 z-50 flex h-[75px] items-center bg-surface px-6 shadow-header md:px-16">
        {/* eslint-disable-next-line @next/next/no-img-element -- static logo asset */}
        <img
          src="/ppcrv-logo.png"
          alt="PPCRV"
          className="h-9 w-9 shrink-0 object-contain"
        />
        <span className="ml-1 font-display text-[28px] leading-[39px] text-logo">
          PPCRV
        </span>
      </div>

      <div className="mx-auto w-full max-w-[1440px] px-4 py-8 md:px-8 lg:px-16">
        {/* Title area */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h1 className="text-[32px] font-extrabold leading-tight text-primary md:text-[40px] md:leading-[54px]">
            {displayTitle}
          </h1>
          {lastUpdated && (
            <p className="text-[15px] font-medium text-body md:text-base">
              Data last updated: {lastUpdated}
            </p>
          )}
        </div>

        {/* Loading state */}
        {loading && !contest && (
          <div className="flex items-center justify-center py-20">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        )}

        {/* Error state */}
        {error && (
          <div className="py-20 text-center">
            <p className="text-lg font-semibold text-title">{error}</p>
            <button
              type="button"
              onClick={() => void fetchData()}
              className="mt-4 rounded-card border-2 border-primary bg-primary px-6 py-2 text-sm font-semibold text-white hover:opacity-90"
            >
              Retry
            </button>
          </div>
        )}

        {/* Empty state */}
        {!loading && !error && !contest && (
          <div className="py-20 text-center">
            <p className="text-lg font-semibold text-title">
              No results available for this contest.
            </p>
          </div>
        )}

        {/* Candidate grid */}
        {contest && (
          <div className="rounded-[8px] border border-border bg-surface p-4">
            <div className={`grid grid-cols-1 gap-3 ${useTwoColumns ? 'lg:grid-flow-col lg:grid-cols-2' : ''}`} style={useTwoColumns ? { gridTemplateRows: `repeat(${Math.ceil(contest.candidates.length / 2)}, auto)` } : undefined}>
              {contest.candidates.map((c) => (
                <CandidateCard
                  key={`${contest.code}-${c.rank}-${c.name}`}
                  candidate={c}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
