export interface GeoStatus {
  name: string;
  totalPrecincts: number;
  reportedPrecincts: number;
  completionRate: number;
}

export type RegionStatus = GeoStatus;
export type ProvinceStatus = GeoStatus;
export type CityStatus = GeoStatus;

export interface VoteShareCandidate {
  name: string;
  party: string;
  votes: number;
  percentage: number;
}

export interface VoteShareResponse {
  contest: string;
  contestName: string;
  totalVotes: number;
  candidates: VoteShareCandidate[];
}

export interface ContestItem {
  code: string;
  name: string;
  category: string;
}

export interface GeoSelection {
  level: 'national' | 'region' | 'province' | 'city';
  region?: string;
  province?: string;
  city?: string;
}
