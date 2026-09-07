'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { type ContestGroup, type ResultsData, type DedicatedContestPageProps } from './components/types';
import Logo from './components/logo';
import MainHeader from './components/main-header';
import CandidateGrid from './components/candidate-grid';
import ContestFooter from './components/contest-footer';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API = getApiUrl();

export default function DedicatedContestPage({
  contestCode,
  displayTitle,
}: Readonly<DedicatedContestPageProps>) {
  const [contest, setContest] = useState<ContestGroup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [timerKey, setTimerKey] = useState(0);
  const [countdown, setCountdown] = useState(10);
  const [bp, setBp] = useState({ sm: false, md: false, lg: false });
  const abortRef = useRef<AbortController | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastVersionRef = useRef<number | null>(null);
  const lastPushAtRef = useRef<number>(0);

  const ITEMS_PER_PAGE = 10;
  const totalPages = Math.max(1, Math.ceil((contest?.candidates.length ?? 0) / ITEMS_PER_PAGE));
  const safePage = Math.min(currentPage, totalPages);
  const pageStart = (safePage - 1) * ITEMS_PER_PAGE;
  const pageCandidates = contest?.candidates.slice(pageStart, pageStart + ITEMS_PER_PAGE) ?? [];
  const totalCandidates = contest?.candidates.length ?? 0;
  const showTwoColumns = totalCandidates > 5;
  const pageStartRank = pageCandidates[0]?.rank;
  const pageEndRank = pageCandidates.at(-1)?.rank;

  const columns = bp.lg && showTwoColumns ? 2 : 1;
  const gridRows = totalPages > 1
    ? Math.ceil(ITEMS_PER_PAGE / columns)
    : Math.ceil(pageCandidates.length / columns);

  useEffect(() => {
    const smQ = window.matchMedia('(min-width: 640px)');
    const mdQ = window.matchMedia('(min-width: 768px)');
    const lgQ = window.matchMedia('(min-width: 1024px)');

    const update = () => setBp({ sm: smQ.matches, md: mdQ.matches, lg: lgQ.matches });
    update();

    smQ.addEventListener('change', update);
    mdQ.addEventListener('change', update);
    lgQ.addEventListener('change', update);

    return () => {
      smQ.removeEventListener('change', update);
      mdQ.removeEventListener('change', update);
      lgQ.removeEventListener('change', update);
    };
  }, []);

  function goToPage(page: number) {
    setCurrentPage(page);
    setTimerKey((k) => k + 1);
  }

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
        void fetchData({ force: true });
        void fetchLastUpdated({ force: true });
      } catch {
        // Malformed payload — rely on the safety net below.
      }
    });

    es.onerror = startFallback;
    es.onopen = stopFallback;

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

  // Auto-advance pagination every 10 seconds
  useEffect(() => {
    if (totalPages <= 1) return;
    const id = setInterval(() => {
      setCurrentPage((p) => (p >= totalPages ? 1 : p + 1));
      setTimerKey((k) => k + 1);
    }, 10000);
    return () => clearInterval(id);
  }, [totalPages]);

  // Countdown — decrements every second
  useEffect(() => {
    if (totalPages <= 1) return;
    const id = setInterval(() => {
      setCountdown((c) => (c <= 1 ? 10 : c - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [totalPages]);

  // Reset countdown when page advances
  useEffect(() => {
    setCountdown(10);
  }, [timerKey]);

  return (
    <main className="relative min-h-screen bg-[#f1f5f9]">
      <Logo />

      <div className="mx-auto w-full max-w-[1600px] px-4 pt-[92px] pb-5 md:px-8">
        <MainHeader title={displayTitle} lastUpdated={lastUpdated} />

        {loading && !contest && (
          <div className="flex items-center justify-center py-20">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        )}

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

        {!loading && !error && !contest && (
          <div className="py-20 text-center">
            <p className="text-lg font-semibold text-title">
              No results available for this contest.
            </p>
          </div>
        )}

        {contest && (
          <div className="w-full">
            <div className="rounded-xl bg-surface p-4 shadow-sm md:p-6">
              <CandidateGrid
                candidates={pageCandidates}
                contestCode={contest.code}
                twoColumns={showTwoColumns}
                gridRows={gridRows}
              />
              <ContestFooter
                safePage={safePage}
                totalPages={totalPages}
                pageStartRank={pageStartRank}
                pageEndRank={pageEndRank}
                totalCandidates={totalCandidates}
                countdown={countdown}
                timerKey={timerKey}
                goToPage={goToPage}
              />
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
