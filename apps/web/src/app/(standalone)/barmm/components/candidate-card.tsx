import { type Candidate, formatVotes } from './types';

export default function CandidateCard({ candidate }: Readonly<{ candidate: Candidate }>) {
  return (
    <div className="flex h-[108px] min-h-[108px] w-full rounded-lg border border-[#E9E9E9] bg-[#F9FAFB]">
      <div className="flex w-[52px] shrink-0 items-center justify-center text-[32px] font-extrabold text-[#00A1E4]">
        {candidate.rank}
      </div>
      <div className="h-[74px] w-[2px] shrink-0 self-center rounded-full bg-[#B0B0B0]" />
      <div className="flex flex-1 flex-col justify-between overflow-hidden py-[17px] pl-4 pr-4">
        <span className="truncate text-[16px] font-semibold uppercase leading-[16px] text-[#1E293B]">
          {candidate.name}
        </span>
        <div className="flex items-baseline justify-between">
          <div>
            <span className="text-[24px] font-extrabold leading-[24px] text-[#1E293B]">
              {formatVotes(candidate.votes)}
            </span>
            <span className="ml-1 text-[16px] font-medium leading-[16px] text-[#64748B]">
              Votes
            </span>
          </div>
          <span className="shrink-0 pr-4 text-[24px] font-extrabold leading-[24px] text-[#0284C7]">
            {candidate.percentage.toFixed(1)}%
          </span>
        </div>
        <div className="h-3 w-full overflow-hidden rounded-md bg-[#0284C7]/15">
          <div
            className="h-full rounded-md bg-[#0284C7] transition-all duration-300"
            style={{ width: `${Math.min(candidate.percentage, 100)}%` }}
          />
        </div>
      </div>
    </div>
  );
}
