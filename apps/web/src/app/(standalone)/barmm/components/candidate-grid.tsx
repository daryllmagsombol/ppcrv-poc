import { type Candidate } from './types';
import CandidateCard from './candidate-card';

interface CandidateGridProps {
  candidates: Candidate[];
  contestCode: string;
  twoColumns: boolean;
  gridRows: number;
}

export default function CandidateGrid({
  candidates,
  contestCode,
  twoColumns,
  gridRows,
}: Readonly<CandidateGridProps>) {
  return (
    <div
      className={`grid grid-cols-1 gap-x-6 gap-y-3 ${twoColumns ? 'lg:grid-flow-col lg:grid-cols-2' : ''}`}
      style={twoColumns ? { gridTemplateRows: `repeat(${gridRows}, 108px)` } : undefined}
    >
      {candidates.map((c) => (
        <CandidateCard
          key={`${contestCode}-${c.rank}-${c.name}`}
          candidate={c}
        />
      ))}
    </div>
  );
}
