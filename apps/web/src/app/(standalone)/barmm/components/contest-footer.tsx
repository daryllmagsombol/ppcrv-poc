import { type PageItem } from './types';

interface ContestFooterProps {
  safePage: number;
  totalPages: number;
  pageStartRank: number | undefined;
  pageEndRank: number | undefined;
  totalCandidates: number;
  countdown: number;
  timerKey: number;
  goToPage: (page: number) => void;
}

function getPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => ({
      key: `page-${i + 1}`,
      label: i + 1,
    }));
  }
  const items: PageItem[] = [{ key: 'page-1', label: 1 }];
  const pgStart = Math.max(2, current - 1);
  const pgEnd = Math.min(total - 1, current + 1);
  if (pgStart > 2) items.push({ key: 'ellipsis-start', label: '\u2026' });
  for (let i = pgStart; i <= pgEnd; i += 1) items.push({ key: `page-${i}`, label: i });
  if (pgEnd < total - 1) items.push({ key: 'ellipsis-end', label: '\u2026' });
  items.push({ key: `page-${total}`, label: total });
  return items;
}

export default function ContestFooter({
  safePage,
  totalPages,
  pageStartRank,
  pageEndRank,
  totalCandidates,
  countdown,
  timerKey,
  goToPage,
}: Readonly<ContestFooterProps>) {
  return (
    <footer className={`${totalPages > 1 ? 'mt-6 pt-4 border-t-[0.3px] border-border' : 'hidden'} flex flex-col sm:flex-row items-center justify-between gap-3 text-[15px] text-body`}>
      <span className="inline-flex items-center px-2.5 py-1 rounded-md bg-title/[0.06] text-title font-semibold">
        Showing Top {pageStartRank}–{pageEndRank} of {totalCandidates} Qualified Political Parties
      </span>
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-1.5">
          <span className="font-medium text-body mr-1">Page</span>
          {getPageItems(safePage, totalPages).map((item) => {
            if (item.label === '\u2026') {
              return (
                <span key={item.key} className="w-[34px] text-center text-[15px] text-body">
                  …
                </span>
              );
            }
            const pageNumber = item.label;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => goToPage(pageNumber)}
                aria-label={`Page ${pageNumber}`}
                aria-current={pageNumber === safePage ? 'page' : undefined}
                className={`h-[34px] w-[34px] rounded-md border text-[15px] font-semibold transition-opacity hover:opacity-80 ${
                  pageNumber === safePage
                    ? 'border-primary bg-primary text-white'
                    : 'border-primary bg-surface text-primary'
                }`}
              >
                {pageNumber}
              </button>
            );
          })}
          <span className="font-medium text-body ml-1">of {totalPages}</span>
        </div>
        <span className="h-4 w-px bg-border" />
        <div className="flex items-center gap-2" title="Screen automatically cycles every 10 seconds">
          <span className="h-1.5 w-1.5 rounded-full bg-primary animate-ping" />
          <span className="hidden md:inline text-[15px] font-medium text-body tabular-nums">Auto-advancing in {countdown}s</span>
          <div key={timerKey} className="w-14 h-1.5 rounded-full bg-title/[0.06] overflow-hidden border border-border">
            <div className="h-full bg-primary rounded-full timer-progress-fill" />
          </div>
        </div>
      </div>
    </footer>
  );
}
