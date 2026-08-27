'use client';

import { ContestItem } from '../types';

interface ContestPickerProps {
  contests: ContestItem[];
  selectedContest: string;
  onSelectContest: (code: string) => void;
}

export default function ContestPicker({ contests, selectedContest, onSelectContest }: Readonly<ContestPickerProps>) {
  if (contests.length === 0) return null;

  return (
    <div className="relative">
      <select
        value={selectedContest}
        onChange={e => onSelectContest(e.target.value)}
        className="h-10 w-full appearance-none rounded-input border-[0.5px] border-border bg-surface px-3 pr-9 text-sm font-medium text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
      >
        {/* Shown only while the contest list is loading / no contest auto-selected yet */}
        {selectedContest === '' && (
          <option value="" disabled>
            Select contest
          </option>
        )}
        {contests.map(c => (
          <option key={c.code} value={c.code}>
            {c.name}
          </option>
        ))}
      </select>
      {/* Chevron-down indicator */}
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-body"
      >
        <path d="M6 9l6 6 6-6" />
      </svg>
    </div>
  );
}
