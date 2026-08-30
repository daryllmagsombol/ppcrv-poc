'use client';

import { useCallback, useEffect, useState } from 'react';
import { ApiError, getParseHistory, type EtlParseRecord } from '@/lib/api';
import StatusBadge, { statusVariant } from './status-badge';
import ErrorDetailsModal from './error-details-modal';

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
}

export default function ParseHistoryCard({
  refreshSignal,
}: Readonly<{ refreshSignal: number }>) {
  const [rows, setRows] = useState<EtlParseRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<EtlParseRecord | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await getParseHistory());
    } catch (e: unknown) {
      setError(e instanceof ApiError ? e.message : 'Failed to load parse history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshSignal]);

  async function copyHash(hash: string) {
    try {
      await globalThis.navigator.clipboard.writeText(hash);
    } catch {
      // clipboard unavailable (e.g. insecure context) — silently ignore
    }
  }

  return (
    <section className="rounded-card bg-surface p-6 shadow-card">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-xl font-bold text-title">Parse History</h2>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="rounded-input border border-border px-3 py-1.5 text-sm font-semibold text-primary hover:bg-zebra disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-3 text-sm text-alert">
          {error}
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead>
            <tr className="bg-primary text-white">
              <th className="px-3 py-2">Filename</th>
              <th className="px-3 py-2">SHA-256</th>
              <th className="px-3 py-2">Rows</th>
              <th className="px-3 py-2">Parsed at</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Error</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.id}-${row.filename}`} className="border-b border-divider odd:bg-zebra">
                <td className="px-3 py-2 text-title">{row.filename}</td>
                <td className="px-3 py-2">
                  <button
                    type="button"
                    title={`Copy ${row.sha256_hash}`}
                    onClick={() => copyHash(row.sha256_hash)}
                    className="font-mono text-xs text-body underline hover:text-title"
                  >
                    {shortHash(row.sha256_hash)}
                  </button>
                </td>
                <td className="px-3 py-2 text-body">
                  {row.csv_row_count?.toLocaleString() ?? '—'}
                </td>
                <td className="px-3 py-2 text-body">
                  {new Date(row.parsed_at).toLocaleString()}
                </td>
                <td className="px-3 py-2">
                  <StatusBadge label={row.status} variant={statusVariant(row.status)} />
                </td>
                <td className="px-3 py-2">
                  {row.error_message ? (
                    <button
                      type="button"
                      onClick={() => setErrorDetail(row)}
                      className="text-xs font-semibold text-alert underline"
                    >
                      View error details
                    </button>
                  ) : (
                    <span className="text-body">—</span>
                  )}
                </td>
              </tr>
            ))}
            {rows.length === 0 && !loading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-body">
                  No parse history recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {errorDetail && (
        <ErrorDetailsModal
          filename={errorDetail.filename}
          parsedAt={errorDetail.parsed_at}
          errorMessage={errorDetail.error_message ?? ''}
          onClose={() => setErrorDetail(null)}
        />
      )}
    </section>
  );
}
