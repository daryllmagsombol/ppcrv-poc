'use client';

import { chartPalette } from '@/design-tokens';

interface CategoryProgressProps {
  /** Set of category strings already captured (e.g., 'NATIONAL', 'PARTY LIST', 'LOCAL', 'Metadata') */
  captured: Set<string>;
  /** Total number of QR codes captured (including Unknown ones) */
  totalCount: number;
}

const METADATA_CATEGORY = 'Metadata';

/** Receipt categories per scan-session type.
    A national session needs NATIONAL + PARTY LIST receipts;
    a BARMM session needs a single LOCAL receipt carrying both contests. */
const RECEIPT_SETS: string[][] = [
  ['NATIONAL', 'PARTY LIST'],
  ['LOCAL'],
];

const CATEGORY_LABELS: Record<string, string> = {
  NATIONAL: 'National',
  'PARTY LIST': 'Party List',
  LOCAL: 'Local',
  Metadata: 'Metadata',
};

/** Chips shown for the session type being scanned. Hidden until the first
    receipt QR identifies it (metadata alone cannot distinguish the two
    flows), then defaults to the national set for national sessions. */
function getActiveCategories(captured: Set<string>): string[] {
  const barmmSet = RECEIPT_SETS.find(set => set.includes('LOCAL'))!;
  const nationalSet = RECEIPT_SETS.find(set => set.includes('NATIONAL'))!;
  if (captured.has('LOCAL')) {
    return [...barmmSet, METADATA_CATEGORY];
  }
  return [...nationalSet, METADATA_CATEGORY];
}

/** True once a receipt-category QR has been captured — the earliest point
    at which the session type is known and chips can be shown. */
function hasReceiptCapture(captured: Set<string>): boolean {
  return RECEIPT_SETS.some(set => set.some(c => captured.has(c)));
}

/** Complete once Metadata plus every receipt of one receipt set is captured. */
function isScanComplete(captured: Set<string>): boolean {
  if (!captured.has(METADATA_CATEGORY)) return false;
  return RECEIPT_SETS.some(set => set.every(c => captured.has(c)));
}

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
  const activeCategories = getActiveCategories(captured);
  const allCaptured = isScanComplete(captured);
  const showChips = hasReceiptCapture(captured);

  return (
    <div className="flex flex-col items-center gap-3">
      {showChips && (
        <div className="flex flex-wrap items-center justify-center gap-3">
          {activeCategories.map(cat => {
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
      )}
      <p className="text-sm text-body">{getProgressLabel(allCaptured, totalCount)}</p>
    </div>
  );
}
