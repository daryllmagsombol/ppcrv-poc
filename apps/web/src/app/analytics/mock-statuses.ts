/**
 * TEMP mock geography statuses for visual verification of the choropleth
 * (one entry per color band + one no-data). Names mirror the ETL parquet
 * values exactly; totals come from real polling-place counts in
 * sample-csv/results.csv so the numbers look plausible.
 *
 * Opt in locally via `.env.local`:
 *   NEXT_PUBLIC_MOCK_MAP_DATA=true
 * Never set that var in deployed environments. Delete this file once live
 * data covers every band.
 */
import type { ProvinceStatus, RegionStatus } from './types';

export const MOCK_PROVINCE_STATUSES: ProvinceStatus[] = [
  { name: 'BASILAN', totalPrecincts: 184, reportedPrecincts: 160, completionRate: 87 }, // green
  { name: 'LANAO DEL SUR', totalPrecincts: 228, reportedPrecincts: 161, completionRate: 71 }, // yellow-green
  { name: 'MAGUINDANAO DEL NORTE', totalPrecincts: 243, reportedPrecincts: 121, completionRate: 50 }, // yellow
  { name: 'MAGUINDANAO DEL SUR', totalPrecincts: 186, reportedPrecincts: 60, completionRate: 32 }, // orange
  { name: 'SPECIAL GEOGRAPHIC AREA', totalPrecincts: 66, reportedPrecincts: 9, completionRate: 14 }, // red
  // TAWI-TAWI intentionally omitted — exercises the gray "No data" band
];

const regionTotal = MOCK_PROVINCE_STATUSES.reduce((sum, p) => sum + p.totalPrecincts, 0);
const regionReported = MOCK_PROVINCE_STATUSES.reduce((sum, p) => sum + p.reportedPrecincts, 0);

export const MOCK_REGION_STATUSES: RegionStatus[] = [
  {
    name: 'BARMM',
    totalPrecincts: regionTotal,
    reportedPrecincts: regionReported,
    completionRate: Math.round((regionReported / regionTotal) * 100),
  },
];

/** Mock data is strictly opt-in per environment — defaults to live API. */
export const USE_MOCK_MAP_DATA = process.env.NEXT_PUBLIC_MOCK_MAP_DATA === 'true';
