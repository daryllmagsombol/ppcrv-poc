'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';

interface Discrepancy {
  contest_code: string;
  contest_name: string;
  candidate: string;
  qr_votes: number;
  db_votes: number;
}

/** Candidates under the same contest grouped for table display. */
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

interface ScanRecordDetail {
  id: number;
  scanned_by: string | null;
  scanned_at: string;
  has_discrepancy: boolean;
  discrepancy_details: Discrepancy[] | null;
}

interface PrecinctRecords {
  precinct_id: string;
  region: string | null;
  province: string | null;
  municipality: string | null;
  barangay: string | null;
  scan_records: ScanRecordDetail[];
}

function geoBreadcrumb(data: PrecinctRecords): string {
  const parts = [data.region, data.province, data.municipality, data.barangay]
    .filter(Boolean);
  return parts.length > 0 ? parts.join(' > ') : 'No location data';
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString('en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function diffColorClass(diff: number): string {
  if (diff > 0) return 'text-amber-700';
  if (diff < 0) return 'text-red-700';
  return '';
}

/** Contest-name divider row followed by that contest's candidate rows. */
function GroupedDiscrepancyRows({
  group,
}: Readonly<{ group: DiscrepancyGroup }>) {
  return (
    <>
      <tr className="bg-zebra">
        <td colSpan={4} className="py-2 pr-2 text-xs font-semibold uppercase tracking-wide text-title lg:text-sm">
          {group.contest_name}
        </td>
      </tr>
      {group.items.map((d) => {
        const diff = d.qr_votes - d.db_votes;
        return (
          <tr key={`${d.contest_code}-${d.candidate}`} className="border-b border-divider">
            <td className="py-1.5 pr-2 font-mono text-xs lg:text-sm">{d.candidate}</td>
            <td className="py-1.5 pr-2 text-right font-mono text-xs tabular-nums lg:text-sm">
              {d.qr_votes.toLocaleString()}
            </td>
            <td className="py-1.5 pr-2 text-right font-mono text-xs tabular-nums lg:text-sm">
              {d.db_votes.toLocaleString()}
            </td>
            <td
              className={`py-1.5 text-right font-mono text-xs tabular-nums lg:text-sm ${diffColorClass(diff)}`}
            >
              {diff > 0 ? '+' : ''}{diff.toLocaleString()}
            </td>
          </tr>
        );
      })}
    </>
  );
}

const API = process.env.NEXT_PUBLIC_API_URL || '';

export default function PrecinctDetailPage() {
  const params = useParams();
  const precinctId = params.precinctId as string;

  const [data, setData] = useState<PrecinctRecords | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetch(`${API}/api/scan/precinct/${encodeURIComponent(precinctId)}/records`, {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) {
          if (res.status === 404) {
            throw new Error('Precinct not found');
          }
          throw new Error(`Server error (${res.status})`);
        }
        return res.json();
      })
      .then(setData)
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Failed to load precinct');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [precinctId]);

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8 md:px-32 lg:max-w-7xl lg:px-10 xl:px-16">
        <Link href="/validate" className="mb-6 inline-flex min-h-[40px] items-center text-sm text-primary hover:underline">
          &larr; Back to Precinct Validation
        </Link>
        <div className="rounded-card border border-border bg-surface p-4 text-center text-sm text-body sm:p-8">
          Loading precinct details...
        </div>
      </main>
    );
  }

  if (error) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8 md:px-32 lg:max-w-7xl lg:px-10 xl:px-16">
        <Link href="/validate" className="mb-6 inline-flex min-h-[40px] items-center text-sm text-primary hover:underline">
          &larr; Back to Precinct Validation
        </Link>
        <div className="rounded-card border border-red-200 bg-red-50 p-4 text-center sm:p-6">
          <p className="font-semibold text-red-700">{error}</p>
        </div>
      </main>
    );
  }

  if (!data) {
    return null;
  }

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 md:px-32 lg:max-w-7xl lg:px-10 xl:px-16">
      <Link href="/validate" className="mb-6 inline-flex min-h-[40px] items-center text-sm text-primary hover:underline">
        &larr; Back to Precinct Validation
      </Link>

      <div className="mb-6">
        <h1 className="text-4xl font-extrabold text-primary">
          Precinct {data.precinct_id}
        </h1>
        <p className="mt-1 text-lg text-body">{geoBreadcrumb(data)}</p>
      </div>

      {data.scan_records.length === 0 ? (
        <div className="rounded-card border border-border bg-surface p-4 text-center shadow-card sm:p-8">
          <p className="text-sm text-body">Precinct not scanned yet</p>
          <Link
            href="/compare"
            className="mt-4 inline-flex min-h-[40px] items-center rounded-card border-2 border-primary bg-primary px-4 py-2 text-xs font-semibold text-surface hover:opacity-90"
          >
            Go to Compare
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          {data.scan_records.map((record, i) => (
            <div
              key={record.id}
              className="rounded-card border border-border bg-surface p-4 shadow-card"
            >
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-sm font-semibold text-title">
                    Scan {i + 1} of {data.scan_records.length}
                  </span>
                  <span className="ml-3 text-xs text-body">
                    {record.scanned_by ? `by ${record.scanned_by}` : 'Unknown'}
                    {' · '}
                    {formatDate(record.scanned_at)}
                  </span>
                </div>
                {record.has_discrepancy ? (
                  <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                    Discrepancies Found
                  </span>
                ) : (
                  <span className="rounded bg-green-100 px-2 py-0.5 text-xs font-semibold text-green-800">
                    No Discrepancies
                  </span>
                )}
              </div>

              {record.has_discrepancy && record.discrepancy_details && record.discrepancy_details.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[480px] text-sm">
                  <thead>
                    <tr className="border-b border-divider text-left text-xs font-semibold uppercase tracking-wide text-body lg:text-sm">
                      <th className="py-2 pr-2">Candidate</th>
                      <th className="py-2 pr-2 text-right">QR Votes</th>
                      <th className="py-2 pr-2 text-right">DB Votes</th>
                      <th className="py-2 text-right">Diff</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groupDiscrepancies(record.discrepancy_details).map((group) => (
                      <GroupedDiscrepancyRows key={group.contest_code} group={group} />
                    ))}
                  </tbody>
                </table>
                </div>
              ) : (
                <p className="text-xs text-legend">No discrepancy details recorded.</p>
              )}
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
