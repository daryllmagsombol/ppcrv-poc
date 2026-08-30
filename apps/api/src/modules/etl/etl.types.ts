export type EtlUploadFile = 'results' | 'precincts' | 'candidates' | 'parties' | 'contest';

export type EtlUploadTarget = 'uploads' | 'ref';

export type EtlJobType = 'aggregate' | 'ref_load';

export interface EtlCapabilities {
  uploadsEnabled: boolean;
  runsEnabled: boolean;
}

export interface UploadUrlResponse {
  url: string;
  key: string;
  expiresIn: number;
}

export interface RunJobResponse {
  jobId: string;
  jobType: EtlJobType;
  taskArn: string;
}

export interface EtlPhaseEvent {
  phase: string;
  detail: string;
  updatedAt: number;
}

export type EtlRunState = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

export interface EtlJobStatus {
  jobId: string;
  jobType: EtlJobType;
  status: EtlRunState;
  phase: string | null;
  phaseHistory: EtlPhaseEvent[];
  ecsState: string | null;
  stopCode: string | null;
  exitCode: number | null;
  taskArn: string | null;
  startedAt: number | null;
  updatedAt: number | null;
}

/**
 * Server-side whitelist: the ONLY (target, file) combinations the API will
 * presign. The key is never taken from client input. The aggregate section's
 * optional candidates.csv goes to ref/ because the cloud aggregate job reads
 * candidates from ref/candidates.csv by default (run_etl_job.py
 * DEFAULT_CANDIDATES_KEY).
 */
export const S3_KEY_WHITELIST: Readonly<Record<string, string>> = {
  'uploads:results': 'uploads/results.csv',
  'uploads:precincts': 'uploads/precincts.csv',
  'ref:results': 'ref/results.csv',
  'ref:precincts': 'ref/precincts.csv',
  'ref:candidates': 'ref/candidates.csv',
  'ref:parties': 'ref/parties.csv',
  'ref:contest': 'ref/contest.csv',
};

export const PRESIGN_EXPIRES_SECONDS = 900;
