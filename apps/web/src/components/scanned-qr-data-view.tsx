'use client';

export interface CandidateVote {
  candidate: string;
  party: string;
  votes: number;
}

export interface ContestResult {
  contest_code: string;
  contest_name: string;
  category: string;
  candidates: CandidateVote[];
}

/** Find the official-DB vote count for a QR candidate by name.
    Returns null when the candidate has no DB counterpart. */
function dbVotesFor(
  dbResults: ContestResult[] | null | undefined,
  contestCode: string,
  candidateName: string,
): number | null {
  if (!dbResults) return null;
  const dbContest = dbResults.find(c => c.contest_code === contestCode);
  if (!dbContest) return null;
  const match = dbContest.candidates.find(c => c.candidate === candidateName);
  return match ? match.votes : null;
}

/** Contest-name divider row color treatment shared with /compare:
    a row is discrepant when the DB count is known and differs from QR. */
function isVoteMismatch(qrVotes: number, dbVotes: number | null): boolean {
  return dbVotes !== null && dbVotes !== qrVotes;
}

/** True when any structured QR candidate's votes differ from the official
    DB count. Unmatched candidates (no DB row, shown as "-") are not counted
    as mismatches — there is no DB number to compare against. */
export function hasVoteMismatch(
  qrParsed: ContestResult[] | null | undefined,
  dbResults: ContestResult[] | null | undefined,
): boolean {
  if (!dbResults || !Array.isArray(qrParsed)) return false;
  return qrParsed.some(contest =>
    contest.contest_code !== 'RAW' &&
    contest.candidates.some(c =>
      isVoteMismatch(c.votes, dbVotesFor(dbResults, contest.contest_code, c.candidate)),
    ),
  );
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

interface ScannedQrDataViewProps {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: ContestResult[];
  qr_metadata?: VcmMetadata;
  warning?: string;
  onUpload: () => void;
  uploading?: boolean;
}

/** BARMM contests have no category mapping — hide the badge instead of
    showing a meaningless "Unknown" label next to the resolved name. */
function showCategoryBadge(category: string): boolean {
  return category.trim().toUpperCase() !== 'UNKNOWN';
}

export function ContestTable({
  contest,
  dbResults,
}: Readonly<{
  contest: ContestResult;
  dbResults?: ContestResult[] | null;
}>) {
  const showDbVotes = dbResults !== undefined && dbResults !== null;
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
      {/* Full width on mobile (cells wrap instead of horizontal scroll);
          480px min-width restored from sm up for a stable desktop layout */}
      <div className="overflow-x-auto">
        <table className="w-full sm:min-w-[480px] border-t-2 border-b-2 border-divider">
          <thead>
            <tr className="text-left text-xs font-semibold uppercase tracking-widest text-body">
              <th className="px-3 py-2">Candidate</th>
              <th className="px-3 py-2 text-right">Scanned Votes</th>
              {showDbVotes && (
                <th className="px-3 py-2 text-right">Electronic Votes</th>
              )}
            </tr>
          </thead>
          <tbody>
            {contest.candidates.map(c => {
              const dbVotes = showDbVotes
                ? dbVotesFor(dbResults, contest.contest_code, c.candidate)
                : null;
              const discrepant = isVoteMismatch(c.votes, dbVotes);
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
                      discrepant ? 'font-bold text-red-700' : 'text-title'
                    }`}
                  >
                    {c.votes.toLocaleString()}
                  </td>
                  {showDbVotes && (
                    <td
                      className={`px-3 py-1.5 text-right font-mono text-sm tabular-nums ${
                        discrepant ? 'font-bold text-red-700' : 'text-title'
                      }`}
                    >
                      {dbVotes === null ? '-' : dbVotes.toLocaleString()}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScannedQrDataView({
  precinct_id,
  region,
  province,
  municipality,
  barangay,
  pollplace,
  qr_parsed,
  qr_metadata,
  warning,
  onUpload,
  uploading,
}: Readonly<ScannedQrDataViewProps>) {
  const contestCodes = Array.from(
    new Set(qr_parsed.map(c => c.contest_code)),
  ).filter(c => c !== 'RAW');
  const hasRawQR = qr_parsed.some(c => c.contest_code === 'RAW');

  return (
    <div className="space-y-6">
      {/* Header card */}
      <div className="rounded-card border border-border bg-surface p-4 shadow-card">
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

      {/* System warning (auto-detect failed, geography lookup error, etc.) */}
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

      {/* Metadata from the metadata QR */}
      {qr_metadata && (
        <div className="rounded-card border border-border bg-surface p-4 shadow-card">
          <h3 className="mb-3 text-lg font-bold text-title">Report Metadata</h3>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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

      {/* Scanned QR Data tables */}
      <div>
        <h3 className="mb-4 text-lg font-bold text-title">
          Scanned QR Data
        </h3>
        {contestCodes.map(code => {
          const contest = qr_parsed.find(c => c.contest_code === code);
          if (!contest) return null;
          return <ContestTable key={`qr-${code}`} contest={contest} />;
        })}
        {contestCodes.length === 0 && !hasRawQR && (
          <div className="rounded-card border border-dashed border-border p-8 text-center text-sm text-legend">
            No QR data scanned
          </div>
        )}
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
