'use client';

import { useId, useState } from 'react';
import type { EtlJobType } from '@/lib/api';
import { runEtlJob } from '@/lib/api';
import type { UploadEntryState, UseEtlUploadsReturn } from '../hooks/use-etl-uploads';

function uploadButtonTitle(
  actionsEnabled: boolean,
  allRequiredSelected: boolean,
): string {
  if (!actionsEnabled) return 'Disabled in local mode';
  if (!allRequiredSelected) return 'Select all required files first';
  return '';
}

function UploadRow({
  id,
  label,
  hint,
  required,
  entry,
  disabled,
  onChange,
}: Readonly<{
  id: string;
  label: string;
  hint?: string;
  required: boolean;
  entry?: UploadEntryState;
  disabled: boolean;
  onChange: (file: File | null) => void;
}>) {
  return (
    <div className="mb-3">
      <label htmlFor={id} className="block text-sm font-semibold text-title">
        {label}
        {required ? ' *' : ' (optional)'}
      </label>
      {hint && <p className="text-xs text-body">{hint}</p>}
      <input
        id={id}
        type="file"
        accept=".csv"
        disabled={disabled}
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
        className="mt-1 w-full rounded-input border border-border p-2 text-sm"
      />
      {entry && entry.fileName && (
        <div className="mt-1 text-xs text-body">
          <span>{entry.fileName}</span>
          {entry.error ? (
            <span role="alert" className="ml-2 text-alert">
              {entry.error}
            </span>
          ) : (
            <span className="ml-2">
              {entry.done ? 'Completed' : `Uploading… ${entry.progress}%`}
            </span>
          )}
        </div>
      )}
      {entry && entry.fileName && !entry.done && !entry.error && (
        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-barTrack">
          <div
            className="h-full bg-primary transition-all"
            style={{ width: `${entry.progress}%` }}
          />
        </div>
      )}
    </div>
  );
}

export default function UploadSectionCard({
  title,
  description,
  uploads,
  actionsEnabled,
  runJobType,
  runLabel,
  onRunStarted,
}: Readonly<{
  title: string;
  description: string;
  uploads: UseEtlUploadsReturn;
  actionsEnabled: boolean;
  runJobType: EtlJobType;
  runLabel: string;
  onRunStarted: (jobId: string, jobType: EtlJobType) => void;
}>) {
  const baseId = useId();
  const [runError, setRunError] = useState<string | null>(null);
  const [runBusy, setRunBusy] = useState(false);

  const uploadsDisabled = !actionsEnabled || uploads.uploading;

  async function onRun() {
    setRunError(null);
    setRunBusy(true);
    try {
      const res = await runEtlJob(runJobType);
      onRunStarted(res.jobId, res.jobType);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : 'Failed to start run.');
    } finally {
      setRunBusy(false);
    }
  }

  const runEnabled =
    actionsEnabled && uploads.uploadsDone && !runBusy && !uploads.uploading;

  return (
    <section className="rounded-card bg-surface p-6 shadow-card">
      <h2 className="text-xl font-bold text-title">{title}</h2>
      <p className="mt-1 text-sm text-body">{description}</p>

      <div className="mt-4">
        {uploads.specs.map((spec) => (
          <UploadRow
            key={spec.file}
            id={`${baseId}-${spec.file}`}
            label={spec.label}
            hint={spec.hint}
            required={spec.required}
            entry={uploads.entries[spec.file]}
            disabled={uploadsDisabled}
            onChange={(file) => uploads.setFile(spec.file, file)}
          />
        ))}
      </div>

      <button
        type="button"
        onClick={uploads.uploadAll}
        disabled={!actionsEnabled || uploads.uploading || !uploads.allRequiredSelected}
        title={uploadButtonTitle(actionsEnabled, uploads.allRequiredSelected)}
        className="rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {uploads.uploading ? 'Uploading…' : 'Upload to S3'}
      </button>

      <button
        type="button"
        onClick={onRun}
        disabled={!runEnabled}
        title={!actionsEnabled ? 'Disabled in local mode' : ''}
        className="ml-3 rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
      >
        {runBusy ? 'Starting…' : runLabel}
      </button>

      {runError && (
        <p role="alert" className="mt-3 text-sm text-alert">
          {runError}
        </p>
      )}
    </section>
  );
}
