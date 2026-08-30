'use client';

import { useEffect, useRef, useState } from 'react';
import { ApiError, getEtlStatus, type EtlJobStatus } from '@/lib/api';
import StatusBadge, { statusVariant } from './status-badge';

const PHASE_STEPS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'download', label: 'Download inputs' },
  { key: 'aggregate', label: 'Aggregate (DuckDB)' },
  { key: 'sync_s3', label: 'Publish to S3' },
  { key: 'publish_efs', label: 'Publish to EFS' },
  { key: 'seed_redis', label: 'Seed Redis' },
];

function phaseIndex(phase: string | null): number {
  if (!phase) return -1;
  return PHASE_STEPS.findIndex((s) => s.key === phase);
}

function dotClassFor(isFailed: boolean, isDone: boolean, isCurrent: boolean): string {
  if (isFailed) return 'bg-alert';
  if (isDone) return 'bg-statusActiveText';
  if (isCurrent) return 'animate-pulse bg-primary';
  return 'bg-barTrack';
}

export default function EtlRunStatus({
  jobId,
  onSettled,
}: Readonly<{
  jobId: string;
  onSettled: () => void;
}>) {
  const [status, setStatus] = useState<EtlJobStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settledRef = useRef<{ done: boolean }>({ done: false });

  useEffect(() => {
    settledRef.current.done = false;
    let cancelled = false;

    async function poll() {
      try {
        const s = await getEtlStatus(jobId);
        if (cancelled) return;
        setStatus(s);
        setError(null);
        const terminal = s.status === 'SUCCEEDED' || s.status === 'FAILED';
        if (terminal && !settledRef.current.done) {
          settledRef.current.done = true;
          onSettled();
        }
      } catch (e: unknown) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) {
          setError('Job not found — it may have just been triggered. Retrying…');
        } else {
          setError(e instanceof ApiError ? e.message : 'Failed to fetch run status.');
        }
      }
    }

    poll();
    const timer = setInterval(poll, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, onSettled]);

  if (error && !status) {
    return (
      <p role="alert" className="mt-4 text-sm text-alert">
        {error}
      </p>
    );
  }
  if (!status) return null;

  const currentIdx = phaseIndex(status.phase);
  const failedIdx = status.status === 'FAILED' ? currentIdx : -1;

  return (
    <div className="mt-4 rounded-input border border-border p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-title">
          Run <span className="font-mono text-xs text-body">{status.jobId.slice(0, 8)}</span>
          {' '}({status.jobType === 'aggregate' ? 'aggregate & seed' : 'ref data load'})
        </p>
        <StatusBadge label={status.status} variant={statusVariant(status.status)} />
      </div>

      {status.jobType === 'aggregate' && (
        <ol className="mt-3 grid gap-2">
          {PHASE_STEPS.map((step, idx) => {
            const isDone = status.status !== 'UNKNOWN' && idx < currentIdx;
            const isCurrent = idx === currentIdx && status.status === 'RUNNING';
            const isFailed = idx === failedIdx && failedIdx >= 0;
            return (
              <li key={step.key} className="flex items-center gap-2 text-sm">
                <span
                  className={`inline-block h-2.5 w-2.5 rounded-full ${dotClassFor(isFailed, isDone, isCurrent)}`}
                />
                <span className={isCurrent || isFailed ? 'font-semibold text-title' : 'text-body'}>
                  {step.label}
                </span>
              </li>
            );
          })}
        </ol>
      )}

      {status.jobType === 'aggregate' && status.status === 'RUNNING' && (
        <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-barTrack">
          <div
            className="h-full animate-pulse bg-primary"
            style={{
              width: `${Math.max(((currentIdx + 1) / PHASE_STEPS.length) * 100, 8)}%`,
            }}
          />
        </div>
      )}

      {status.status === 'FAILED' && (
        <p role="alert" className="mt-2 text-sm text-alert">
          Run failed. See the Parse History table for the error details (SNS was also notified).
        </p>
      )}
      {status.status === 'SUCCEEDED' && (
        <p className="mt-2 text-sm text-statusActiveText">Run completed successfully.</p>
      )}
    </div>
  );
}
