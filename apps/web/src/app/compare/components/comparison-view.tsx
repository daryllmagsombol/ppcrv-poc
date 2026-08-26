'use client';

import { useState } from 'react';

/** Derive a human-readable contest label from the contest code */
function contestLabel(code: string): string {
  const prefix = code.slice(0, 3);
  const map: Record<string, string> = {
    '003': 'Senator',
    '004': 'Governor',
    '005': 'Vice Governor',
    '006': 'Provincial Board',
    '007': 'House of Reps',
    '008': 'Mayor',
    '009': 'Vice Mayor',
    '010': 'Councilor',
    '011': 'Party List',
  };
  return map[prefix] || `Contest ${code}`;
}

interface CandidateVote {
  candidate: string;
  party: string;
  votes: number;
}

interface ContestResult {
  contest_code: string;
  contest_name: string;
  category: string;
  candidates: CandidateVote[];
}

interface Discrepancy {
  contest_code: string;
  contest_name: string;
  candidate: string;
  qr_votes: number;
  db_votes: number;
}

interface VcmMetadata {
  type: string;
  precinct_id: string;
  report_hash: string;
  result_hash: string;
  registered_voters: number;
  cast_ballots: number;
  remaining_ballots: number;
  voter_turnout_pct: number;
}

interface ComparisonViewProps {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: ContestResult[];
  db_results: ContestResult[];
  has_discrepancy: boolean;
  discrepancy_details: Discrepancy[];
  qr_metadata?: VcmMetadata;
  warning?: string;
  onUpload: () => void;
  uploading?: boolean;
}

function isDiscrepant(
  contestCode: string,
  candidateName: string,
  discrepancies: Discrepancy[],
): boolean {
  return discrepancies.some(
    d => d.contest_code === contestCode && d.candidate === candidateName,
  );
}

/** Candidates under the same contest grouped for summary display. */
interface DiscrepancyGroup {
  contest_code: string;
  contest_name: string;
  items: Discrepancy[];
}

/** Group discrepancies by contest, preserving first-appearance order. */
function groupDiscrepancies(details: Discrepancy[]): DiscrepancyGroup[] {
  const groups = new Map<string, DiscrepancyGroup>();
  for (const d of details) {
    let group = groups.get(d.contest_code);
    if (!group) {
      group = { contest_code: d.contest_code, contest_name: d.contest_name, items: [] };
      groups.set(d.contest_code, group);
    }
    group.items.push(d);
  }
  return Array.from(groups.values());
}

/** BARMM contests have no category mapping — hide the badge instead of
    showing a meaningless "Unknown" label next to the resolved name. */
function showCategoryBadge(category: string): boolean {
  return category.trim().toUpperCase() !== 'UNKNOWN';
}

function ContestTable({
  contest,
  discrepancies,
}: Readonly<{
  contest: ContestResult;
  discrepancies: Discrepancy[];
}>) {
  return (
    <div className="mb-6">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-base font-bold text-title">
          {contest.contest_name}
        </h3>
        {showCategoryBadge(contest.category) && (
          <span className="rounded bg-zebra px-2 py-0.5 text-xs font-semibold uppercase text-title">
            {contest.category}
          </span>
        )}
      </div>
      {/* overflow-x-auto so candidate/votes cells scroll horizontally on mobile */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-t-2 border-b-2 border-divider">
        <thead>
          <tr className="text-left text-xs font-semibold uppercase tracking-widest text-body">
            <th className="px-3 py-2">Candidate</th>
            <th className="px-3 py-2 text-right">Votes</th>
          </tr>
        </thead>
        <tbody>
          {contest.candidates.map(c => {
            const discrepant = isDiscrepant(contest.contest_code, c.candidate, discrepancies);
            return (
              <tr
                key={`${contest.contest_code}-${c.candidate}`}
                className={discrepant ? 'bg-red-100' : 'even:bg-zebra'}
              >
                <td
                  className={`px-3 py-1.5 text-sm font-medium ${
                    discrepant ? 'font-bold text-red-800' : 'text-title'
                  }`}
                >
                  {c.candidate}
                </td>
                <td
                  className={`px-3 py-1.5 text-right font-mono text-sm tabular-nums ${
                    discrepant ? 'font-bold text-red-700' : ''
                  }`}
                >
                  {c.votes.toLocaleString()}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
    </div>
  );
}

export function ComparisonView({
  precinct_id,
  region,
  province,
  municipality,
  barangay,
  pollplace,
  qr_parsed,
  db_results,
  has_discrepancy,
  discrepancy_details,
  qr_metadata,
  warning,
  onUpload,
  uploading,
}: Readonly<ComparisonViewProps>) {
  // Merge all contest codes from both sides for synced display
  const allContestCodes = new Set<string>();
  qr_parsed.forEach(c => allContestCodes.add(c.contest_code));
  db_results.forEach(c => allContestCodes.add(c.contest_code));

  const contestCodes = Array.from(allContestCodes).filter(c => c !== 'RAW');
  const hasRawQR = qr_parsed.some(c => c.contest_code === 'RAW');
  const [discrepanciesOpen, setDiscrepanciesOpen] = useState(false);

  return (
    <div className="space-y-6">
      {/* Header — flex-wrap so the status badge drops below on narrow screens */}
      <div className="rounded-card border border-border bg-surface p-4 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold text-title">
              Precinct: {precinct_id}
            </h2>
            {region && (
              <p className="mt-1 text-sm text-body">
                {[barangay, municipality, province, region].filter(Boolean).join(' › ')}
                {pollplace && <span className="ml-2 text-legend">| {pollplace}</span>}
              </p>
            )}
          </div>
          {has_discrepancy ? (
            <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-semibold text-red-700">
              ⚠ Discrepancy Found
            </span>
          ) : (
            <span className="rounded-full bg-green-100 px-3 py-1 text-sm font-semibold text-green-700">
              ✓ Match Verified
            </span>
          )}
        </div>
      </div>

      {/* System warning (auto-detect failed, DB query error, etc.) */}
      {warning && (
        <div className="rounded-card border border-orange-300 bg-orange-50 p-4">
          <p className="text-sm font-medium text-orange-800">{warning}</p>
        </div>
      )}

      {/* Raw unparsed QR data warning */}
      {hasRawQR && (
        <div className="rounded-card border border-yellow-200 bg-yellow-50 p-4">
          <p className="text-sm text-yellow-800">
            Some QR codes could not be parsed as structured data. Raw text is shown below.
          </p>
          <pre className="mt-2 max-h-48 overflow-y-auto overflow-x-auto rounded bg-yellow-100 p-2 text-xs text-yellow-900">
            {qr_parsed
              .filter(c => c.contest_code === 'RAW')
              .map(c => c.candidates.map(cd => cd.candidate).join('\n'))
              .join('\n---\n')}
          </pre>
        </div>
      )}

      {/* Metadata from QR3 */}
      {qr_metadata && (
        <div className="rounded-card border border-border bg-surface p-4 shadow-card">
          <h3 className="mb-3 text-lg font-bold text-title">Report Metadata</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Hashes */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Report Hash
              </p>
              <p className="break-all font-mono text-xs text-title">
                {qr_metadata.report_hash}
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Result Hash
              </p>
              <p className="break-all font-mono text-xs text-title">
                {qr_metadata.result_hash}
              </p>
            </div>
            {/* Voter turnout */}
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                Voter Turnout
              </p>
              <p className="font-mono text-sm text-title">
                {qr_metadata.registered_voters.toLocaleString()} registered
                <span className="mx-1.5 text-legend">|</span>
                {qr_metadata.cast_ballots.toLocaleString()} cast
                <span className="mx-1.5 text-legend">|</span>
                {qr_metadata.voter_turnout_pct}%
              </p>
            </div>
            <div className="space-y-1.5">
              <p className="text-xs font-semibold uppercase tracking-wider text-body">
                VCM Type
              </p>
              <p className="font-mono text-sm text-title">{qr_metadata.type}</p>
            </div>
          </div>
        </div>
      )}

      {/* Discrepancy summary — grouped per contest, collapsible */}
      {discrepancy_details.length > 0 && (
        <div className="rounded-card border border-red-200 bg-red-50 p-4">
          <button
            type="button"
            onClick={() => setDiscrepanciesOpen(o => !o)}
            aria-expanded={discrepanciesOpen}
            className="flex w-full items-center justify-between text-left font-semibold text-red-800"
          >
            <span>Discrepancies ({discrepancy_details.length})</span>
            <span
              aria-hidden="true"
              className={`transition-transform ${discrepanciesOpen ? 'rotate-90' : ''}`}
            >
              ▸
            </span>
          </button>
          {discrepanciesOpen && (
            <div className="mt-3 space-y-4">
              {groupDiscrepancies(discrepancy_details).map(group => (
                <div key={group.contest_code}>
                  <h5 className="mb-1 text-xs font-semibold uppercase tracking-wide text-red-800">
                    {group.contest_name} ({group.items.length})
                  </h5>
                  <ul className="space-y-1 text-sm text-red-700">
                    {group.items.map(d => (
                      <li key={`${d.contest_code}-${d.candidate}`}>
                        {d.candidate}: QR has{' '}
                        <strong>{d.qr_votes.toLocaleString()}</strong>, DB has{' '}
                        <strong>{d.db_votes.toLocaleString()}</strong>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Side-by-side tables */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        {/* Scanned QR Data */}
        <div>
          <h3 className="mb-4 text-lg font-bold text-title">
            Scanned QR Data
          </h3>
          {contestCodes.map(code => {
            const qrContest = qr_parsed.find(c => c.contest_code === code);
            if (!qrContest) {
              return (
                <div
                  key={`qr-${code}`}
                  className="mb-6 rounded-card border border-dashed border-border p-4 text-center text-sm text-legend"
                >
                  No QR data for {contestLabel(code)}
                </div>
              );
            }
            return (
              <ContestTable
                key={`qr-${code}`}
                contest={qrContest}
                discrepancies={discrepancy_details}
              />
            );
          })}
          {contestCodes.length === 0 && !hasRawQR && (
            <div className="rounded-card border border-dashed border-border p-8 text-center text-sm text-legend">
              No QR data scanned
            </div>
          )}
        </div>

        {/* Official DB Results */}
        <div>
          <h3 className="mb-4 text-lg font-bold text-title">
            Official Results
          </h3>
          {contestCodes.map(code => {
            const dbContest = db_results.find(c => c.contest_code === code);
            if (!dbContest) {
              return (
                <div
                  key={`db-${code}`}
                  className="mb-6 rounded-card border border-dashed border-border p-4 text-center text-sm text-legend"
                >
                  No data in DB for {contestLabel(code)}
                </div>
              );
            }
            return (
              <ContestTable
                key={`db-${code}`}
                contest={dbContest}
                discrepancies={discrepancy_details}
              />
            );
          })}
          {db_results.length === 0 && (
            <div className="rounded-card border border-dashed border-border p-8 text-center text-sm text-legend">
              Precinct not found in official results
            </div>
          )}
        </div>
      </div>

      {/* Upload button */}
      <div className="flex justify-center pt-4">
        <button
          onClick={onUpload}
          disabled={uploading}
          className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
        >
          {uploading ? 'Uploading...' : 'Upload & Save'}
        </button>
      </div>
    </div>
  );
}
