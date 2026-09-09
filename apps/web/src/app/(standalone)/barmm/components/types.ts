export interface Candidate {
  rank: number;
  name: string;
  party: string;
  votes: number;
  percentage: number;
}

export interface ContestGroup {
  code: string;
  name: string;
  category: string;
  totalVotes: number;
  candidates: Candidate[];
  totals: { votesCast: number; overVotes: number; underVotes: number };
}

export interface ResultsData {
  level: string;
  contests: ContestGroup[];
}

export interface DedicatedContestPageProps {
  contestCode: string;
  titleLine1: string;
  titleLine2: string;
}

export interface PageItem {
  key: string;
  label: number | '\u2026';
}

export function formatVotes(n: number): string {
  return n.toLocaleString('en-PH');
}
