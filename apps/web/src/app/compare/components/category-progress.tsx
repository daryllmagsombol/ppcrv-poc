'use client';

import { chartPalette } from '@/design-tokens';

interface CategoryProgressProps {
  /** Set of category strings already captured (e.g., 'NATIONAL', 'PARTY LIST', 'Metadata') */
  captured: Set<string>;
  /** Total number of QR codes captured (including Unknown ones) */
  totalCount: number;
}

const KNOWN_CATEGORIES = ['NATIONAL', 'PARTY LIST', 'Metadata'] as const;

const CATEGORY_LABELS: Record<string, string> = {
  NATIONAL: 'National',
  'PARTY LIST': 'Party List',
  Metadata: 'Metadata',
};

/** chartPalette[1] = System/Success/300 — the "captured" state color. */
const SUCCESS_COLOR = chartPalette[1];

/** Captured chips: solid palette-success fill/border; uncaptured: neutral.
    Separate methods per state instead of a boolean flag (Sonar). */
function getCapturedChipClass(): string {
  return 'text-title';
}

function getUncapturedChipClass(): string {
  return 'border-border bg-surface text-legend';
}

function getCapturedChipStyle(): React.CSSProperties | undefined {
  return {
    borderColor: SUCCESS_COLOR,
    backgroundColor: SUCCESS_COLOR,
  };
}

function getUncapturedChipStyle(): React.CSSProperties | undefined {
  return undefined;
}

// Two independent labels per state instead of a nested ternary chain (Sonar):
// the "all captured" banner and the plain count line each early-return.
function getProgressLabel(allCaptured: boolean, totalCount: number): string {
  if (allCaptured) {
    return `✓ All QR codes captured (${totalCount})`;
  }
  const pluralSuffix = totalCount === 1 ? '' : 's';
  return `${totalCount} QR code${pluralSuffix} captured`;
}

export function CategoryProgress({
  captured,
  totalCount,
}: Readonly<CategoryProgressProps>) {
  const allCaptured = KNOWN_CATEGORIES.every(c => captured.has(c));

  return (
    <div className="flex flex-col items-center gap-3">
      <div className="flex flex-wrap items-center justify-center gap-3">
        {KNOWN_CATEGORIES.map(cat => {
          const isDone = captured.has(cat);
          return (
            <div
              key={cat}
              className={`flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-xs font-semibold transition-all ${isDone ? getCapturedChipClass() : getUncapturedChipClass()}`}
              style={isDone ? getCapturedChipStyle() : getUncapturedChipStyle()}
            >
              <span>{CATEGORY_LABELS[cat] || cat}</span>
              {isDone && <span>✓</span>}
            </div>
          );
        })}
      </div>
      <p className="text-sm text-body">{getProgressLabel(allCaptured, totalCount)}</p>
    </div>
  );
}
