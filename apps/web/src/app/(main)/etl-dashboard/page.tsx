'use client';

import { useCallback, useEffect, useState } from 'react';
import { getEtlCapabilities, type EtlJobType } from '@/lib/api';
import ParseHistoryCard from './components/parse-history-card';
import UploadSectionCard from './components/upload-section-card';
import EtlRunStatus from './components/etl-run-status';
import { useEtlUploads } from './hooks/use-etl-uploads';
import type { UploadFieldSpec } from './hooks/use-etl-uploads';

const REF_SPECS: readonly UploadFieldSpec[] = [
  { file: 'parties', label: 'parties.csv', required: true },
  { file: 'contest', label: 'contest.csv', required: true },
  { file: 'precincts', label: 'precincts.csv', required: true },
  { file: 'candidates', label: 'candidates.csv', required: true },
  {
    file: 'results',
    label: 'results.csv',
    required: true,
    hint: 'Provides TOTALIZATION_ORDER for ref_candidates.position',
  },
];

const AGGREGATE_SPECS: readonly UploadFieldSpec[] = [
  { file: 'results', label: 'results.csv', required: true },
  { file: 'precincts', label: 'precincts.csv', required: true },
  {
    file: 'candidates',
    label: 'candidates.csv',
    required: false,
    hint: 'Required for BARMM-format results (CANDIDATE_CODE). Uploaded to ref/candidates.csv.',
    target: 'ref',
  },
];

export default function EtlDashboardPage() {
  const [capabilities, setCapabilities] = useState({
    uploadsEnabled: false,
    runsEnabled: false,
  });
  const [capsLoaded, setCapsLoaded] = useState(false);
  const [runningJob, setRunningJob] = useState<{
    jobId: string;
    jobType: EtlJobType;
  } | null>(null);
  const [historyRefreshSignal, setHistoryRefreshSignal] = useState(0);

  useEffect(() => {
    getEtlCapabilities()
      .then(setCapabilities)
      .catch(() => setCapabilities({ uploadsEnabled: false, runsEnabled: false }))
      .finally(() => setCapsLoaded(true));
  }, []);

  const refUploads = useEtlUploads('ref', REF_SPECS);
  const aggregateUploads = useEtlUploads('uploads', AGGREGATE_SPECS);

  const onRunSettled = useCallback(() => {
    setHistoryRefreshSignal((n) => n + 1);
  }, []);

  function onRunStarted(jobId: string, jobType: EtlJobType) {
    setRunningJob({ jobId, jobType });
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-32">
      <header className="mb-6">
        <h1 className="text-center text-4xl font-extrabold text-primary md:text-left">
          ETL Dashboard
        </h1>
        <p className="mt-1 text-center text-sm text-body md:text-left">
          Upload official-results CSVs, refresh reference tables, and run the aggregation pipeline.
        </p>
      </header>

      {capsLoaded && !capabilities.runsEnabled && (
        <div
          className="mb-6 rounded-card border border-overvote bg-surface p-4 text-sm text-title"
          role="status"
        >
          Local mode — uploads and runs are disabled. Deploy to cloud for full testing.
        </div>
      )}

      <div className="space-y-6">
        <UploadSectionCard
          title="Ref data upload (load_ref_data)"
          description="Uploads the 5 reference CSVs to s3://<etl-bucket>/ref/ and reloads the ref_* tables in Aurora."
          uploads={refUploads}
          actionsEnabled={capabilities.uploadsEnabled}
          runJobType="ref_load"
          runLabel="Run ref data load"
          onRunStarted={onRunStarted}
        />

        <UploadSectionCard
          title="Aggregate & seed upload"
          description="Uploads results.csv and precincts.csv to s3://<etl-bucket>/uploads/ and runs the full aggregate → publish → seed pipeline. An optional BARMM candidates.csv goes to ref/."
          uploads={aggregateUploads}
          actionsEnabled={capabilities.uploadsEnabled}
          runJobType="aggregate"
          runLabel="Run aggregate & seed"
          onRunStarted={onRunStarted}
        />

        {runningJob && (
          <section className="rounded-card bg-surface p-6 shadow-card">
            <h2 className="text-xl font-bold text-title">Current run</h2>
            <EtlRunStatus jobId={runningJob.jobId} onSettled={onRunSettled} />
          </section>
        )}

        <ParseHistoryCard refreshSignal={historyRefreshSignal} />
      </div>
    </main>
  );
}
