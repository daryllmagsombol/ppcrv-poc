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
  titleLine1,
  titleLine2,
}: Readonly<DedicatedContestPageProps>) {
  const [contest, setContest] = useState<ContestGroup | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [timerKey, setTimerKey] = useState(0);
  const [countdown, setCountdown] = useState(10);
  const [bp, setBp] = useState({ sm: false, md: false, lg: false });
  const [shouldStack, setShouldStack] = useState(true);
  const containerRef = useRef<HTMLDivElement>(null);
  const titleMeasureRef = useRef<HTMLDivElement>(null);
  const dataUpdateMeasureRef = useRef<HTMLDivElement>(null);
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

  // Dynamic width-based layout: measure container vs subtitle + data-update natural widths
  useEffect(() => {
    const container = containerRef.current;
    const titleEl = titleMeasureRef.current;
    const dataEl = dataUpdateMeasureRef.current;
    if (!container || !titleEl || !dataEl) return;

    const measure = () => {
      const containerW = container.getBoundingClientRect().width;
      const titleW = titleEl.getBoundingClientRect().width;
      const dataW = dataEl.getBoundingClientRect().width;
      const gap = 16;
      setShouldStack((titleW + dataW + gap) > containerW);
    };

    measure();

    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [titleLine2, lastUpdated, bp]);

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
      if (!res.ok) {
        // API returned error (e.g., no Parquet data) — treat as empty state
        if (!controller.signal.aborted) {
          setContest(null);
          setError(null);
        }
        return;
      }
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

      <div className="px-4 pt-[92px] pb-5 md:px-8">
        <MainHeader title={titleLine1} />

        {loading && !contest && (
          <div className="flex items-center justify-center py-20">
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-primary border-t-transparent" />
          </div>
        )}

        {!loading && !contest && (
          <div className="rounded-xl bg-surface p-4 shadow-sm md:p-6">
            <div className="border-b border-body pb-4 mb-6">
              <h2 className="text-[22px] md:text-[30px] font-bold text-title tracking-tight">
                {titleLine2}
              </h2>
            </div>
            <div className="flex min-h-[460px] flex-col items-center justify-center text-center">
              <div className="relative mb-6">
                <div className="absolute -inset-3 rounded-full bg-sky-100/50 blur-sm" />
                <div className="relative flex h-20 w-20 items-center justify-center rounded-2xl bg-surface shadow-sm">
                  <svg className="h-10 w-10 text-primary opacity-85" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 22h14" /><path d="M5 2h14" />
                    <path d="M17 22v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22" />
                    <path d="M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2" />
                    <circle cx="12" cy="12" r="1" fill="currentColor" />
                  </svg>
                </div>
              </div>
              <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-sky-200/80 bg-[#E0F2FE] px-3.5 py-1.5 text-xs font-semibold tracking-wide text-[#0369A1] shadow-[0_1px_2px_rgba(2,132,199,0.06)]">
                <span className="h-2 w-2 rounded-full bg-primary pulse-dot" />
                System Active • Awaiting Data Input
              </div>
              <h3 className="mb-2.5 text-xl font-bold tracking-tight text-title sm:text-[22px]">
                Waiting for Initial Election Transmission
              </h3>
              <p className="mb-8 max-w-[520px] text-sm leading-relaxed text-body">
                Data for this contest has not yet been received. The dashboard will update
                automatically as verified precinct records arrive from certified field
                transmissions.
              </p>
            </div>
          </div>
        )}

        {contest && (
          <div className="w-full">
            <div ref={containerRef} className="relative rounded-xl bg-surface p-4 shadow-sm md:p-6">
              {/* Hidden measuring elements — same font, natural width */}
              <div className="pointer-events-none invisible absolute h-0 overflow-hidden" aria-hidden="true">
                <div
                  ref={titleMeasureRef}
                  className="inline-block whitespace-nowrap text-[22px] md:text-[30px] font-bold tracking-tight"
                >
                  {titleLine2}
                </div>
                {lastUpdated && (
                  <div
                    ref={dataUpdateMeasureRef}
                    className="inline-block whitespace-nowrap text-xs md:text-sm font-medium"
                  >
                    <span>Data last updated: </span>
                    <span className="font-semibold">{lastUpdated}</span>
                  </div>
                )}
              </div>

              {/* Visible layout — driven by dynamic width measurement */}
              {shouldStack ? (
                <div className="flex flex-col gap-1 border-b border-body pb-4 mb-6">
                  <h2 className="text-[22px] md:text-[30px] font-bold text-title tracking-tight">
                    {titleLine2}
                  </h2>
                  {lastUpdated && (
                    <div className={`whitespace-nowrap text-xs md:text-sm font-medium text-body ${bp.md ? 'self-end text-right' : 'text-left'}`}>
                      <span>Data last updated: </span>
                      <span className="font-semibold text-title">{lastUpdated}</span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-4 border-b border-body pb-4 mb-6">
                  <h2 className="min-w-0 flex-1 text-[22px] md:text-[30px] font-bold text-title tracking-tight">
                    {titleLine2}
                  </h2>
                  {lastUpdated && (
                    <div className="whitespace-nowrap text-xs md:text-sm font-medium text-body text-right">
                      <span>Data last updated: </span>
                      <span className="font-semibold text-title">{lastUpdated}</span>
                    </div>
                  )}
                </div>
              )}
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
