'use client';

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
}

function ContestTable({ contest }: Readonly<{ contest: ContestGroup }>) {
  return (
    // content-visibility skips layout/paint of off-screen tables, keeping the
    // loading re-render of large contest lists cheap.
    <div className="mb-8 [content-visibility:auto] [contain-intrinsic-size:auto_480px]">
      <div className="mb-3 flex items-center gap-3">
        {/* §3.3 type/section-title — Bold 32, colored primary */}
        <h2 className="text-3xl font-bold text-primary">
          {contest.name}
        </h2>
        <span className="rounded-card border border-divider bg-surface px-2 py-0.5 text-xs font-semibold text-body">
          {contest.category}
        </span>
      </div>
      {/* §5.4 results table: card container, primary header band (radius 8 top-only).
           Horizontal scroll only when the 5-column table genuinely can't fit —
           overscroll containment keeps wheel/gesture scroll from being trapped. */}
      <div className="overflow-x-auto overscroll-x-contain rounded-card border border-border bg-surface shadow-card">
        <table className="w-full min-w-[600px] lg:min-w-0">
          <thead>
            <tr className="bg-primary text-left text-base font-medium text-surface">
              <th className="px-4 py-4 sm:px-6 sm:py-6">Rank</th>
              <th className="px-4 py-4 sm:px-6 sm:py-6">Candidate</th>
              <th className="px-4 py-4 sm:px-6 sm:py-6">Party</th>
              <th className="px-4 py-4 text-right sm:px-6 sm:py-6">Votes</th>
              <th className="px-4 py-4 text-right sm:px-6 sm:py-6">%</th>
            </tr>
          </thead>
          <tbody>
            {contest.candidates.map((c) => (
              // m8: Use unique key (code + rank + name) instead of rank-only
              <tr
                key={`${contest.code}-${c.rank}-${c.name}`}
                className="border-b border-divider even:bg-zebra"
              >
                <td className="px-4 py-4 text-base tabular-nums text-body sm:px-6 sm:py-6">{c.rank}</td>
                <td className="px-4 py-4 text-base font-semibold text-title sm:px-6 sm:py-6">{c.name}</td>
                <td className="px-4 py-4 text-base text-body sm:px-6 sm:py-6">{c.party}</td>
                <td className="px-4 py-4 text-right text-base tabular-nums text-body sm:px-6 sm:py-6">{c.votes.toLocaleString()}</td>
                <td className="px-4 py-4 text-right text-base tabular-nums text-body sm:px-6 sm:py-6">{c.percentage}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 text-right text-xs text-body">
        Total votes: {contest.totalVotes.toLocaleString()}
      </div>
    </div>
  );
}

export function ResultsTable({ contests, loading }: Readonly<ResultsTableProps>) {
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
            <ContestTable key={contest.code} contest={contest} />
          ))}
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="mt-6 rounded-card border border-border bg-surface p-4 text-center text-sm text-body shadow-card sm:p-8">
        Loading results...
      </div>
    );
  }

  if (contests.length === 0) {
    return (
      <div className="mt-6 rounded-card border border-border bg-surface p-4 text-center text-sm text-body shadow-card sm:p-8">
        Select a contest to view results.
      </div>
    );
  }

  return (
    <div className="mt-6">
      {contests.map((contest) => (
        <ContestTable key={contest.code} contest={contest} />
      ))}
    </div>
  );
}
