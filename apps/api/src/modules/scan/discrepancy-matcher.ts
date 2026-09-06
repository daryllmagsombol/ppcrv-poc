import { CandidateVote, ContestResult, Discrepancy } from './interfaces';

export function findDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
  return [...findQrToDbDiscrepancies(qr, db), ...findDbToQrDiscrepancies(db, qr)];
}

function findQrToDbDiscrepancies(qr: ContestResult[], db: ContestResult[]): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrContest of qr) {
    // Skip RAW entries — they're unparsed text, not structured vote data
    if (qrContest.contest_code === 'RAW') continue;
    const dbContest = db.find(c => c.contest_code === qrContest.contest_code);
    if (dbContest) {
      discrepancies.push(...findQrContestDiscrepancies(qrContest, dbContest));
    } else {
      // QR contest not found in DB at all → flag every candidate
      discrepancies.push(...findQrContestMissingInDb(qrContest));
    }
  }
  return discrepancies;
}

function findQrContestMissingInDb(qrContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrCandidate of qrContest.candidates) {
    if (qrCandidate.candidate === 'Unparsed QR Data') continue;
    // Zero-vs-zero agreement: absent from DB but votes already match at 0
    if (qrCandidate.votes === 0) continue;
    discrepancies.push(flagQrCandidateDiscrepancy(qrContest, qrCandidate));
  }
  return discrepancies;
}

function findQrContestDiscrepancies(qrContest: ContestResult, dbContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const qrCandidate of qrContest.candidates) {
    if (qrCandidate.candidate === 'Unparsed QR Data') continue;
    const dbCandidate = matchDbCandidate(dbContest.candidates, qrCandidate);
    if (!dbCandidate) {
      // Zero-vs-zero agreement: absent from DB but votes already match at 0
      if (qrCandidate.votes === 0) continue;
      // QR candidate missing from DB → flag with db_votes: 0
      discrepancies.push(flagQrCandidateDiscrepancy(qrContest, qrCandidate));
    } else if (dbCandidate.votes !== qrCandidate.votes) {
      discrepancies.push(flagVoteMismatch(qrContest, qrCandidate, dbCandidate));
    }
  }
  return discrepancies;
}

function findDbToQrDiscrepancies(db: ContestResult[], qr: ContestResult[]): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const dbContest of db) {
    const qrContest = qr.find(c => c.contest_code === dbContest.contest_code);
    if (qrContest) {
      discrepancies.push(...findDbContestDiscrepancies(dbContest, qrContest));
    } else {
      // DB contest not found in QR → flag only non-zero candidates
      discrepancies.push(...findDbContestMissingInQr(dbContest));
    }
  }
  return discrepancies;
}

function findDbContestMissingInQr(dbContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (const dbCandidate of dbContest.candidates) {
    if (dbCandidate.votes === 0) continue;
    discrepancies.push(flagDbCandidateDiscrepancy(dbContest, dbCandidate));
  }
  return discrepancies;
}

function findDbContestDiscrepancies(dbContest: ContestResult, qrContest: ContestResult): Discrepancy[] {
  const discrepancies: Discrepancy[] = [];
  for (let idx = 0; idx < dbContest.candidates.length; idx++) {
    const dbCandidate = dbContest.candidates[idx];
    if (dbCandidate.candidate === 'Unparsed QR Data') continue;
    const qrCandidate = matchQrCandidate(qrContest.candidates, dbCandidate, idx);
    if (!qrCandidate) {
      // Zero-vs-zero agreement: absent from QR but votes already match at 0
      if (dbCandidate.votes === 0) continue;
      // DB candidate missing from QR → flag with qr_votes: 0
      discrepancies.push(flagDbCandidateDiscrepancy(dbContest, dbCandidate));
    }
  }
  return discrepancies;
}

/**
 * Find a DB candidate matching a QR candidate. Tries name match first,
 * then falls back to position-based matching when the QR candidate has
 * a stored position number.
 */
function matchDbCandidate(
  dbList: CandidateVote[],
  qrCandidate: CandidateVote,
): CandidateVote | undefined {
  // 1. Exact name match
  const byName = dbList.find(c => c.candidate === qrCandidate.candidate);
  if (byName) return byName;

  // 2. Position-based fallback (QR position X → DB index X-1)
  if (qrCandidate.position !== undefined) {
    const idx = qrCandidate.position - 1;
    const byPosition = dbList[idx];
    if (byPosition && byPosition.votes === qrCandidate.votes) {
      // Same position + same vote count → same candidate, different name
      return byPosition;
    }
  }

  return undefined;
}

/**
 * Find a QR candidate matching a DB candidate. Same strategy.
 */
function matchQrCandidate(
  qrList: CandidateVote[],
  dbCandidate: CandidateVote,
  index: number, // position in the DB list (used for fallback)
): CandidateVote | undefined {
  // 1. Exact name match
  const byName = qrList.find(c => c.candidate === dbCandidate.candidate);
  if (byName) return byName;

  // 2. Position-based fallback (DB index X → QR position X+1)
  const byPosition = qrList.find(c => c.position === index + 1);
  if (byPosition && byPosition.votes === dbCandidate.votes) {
    return byPosition;
  }

  return undefined;
}

function flagQrCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
  return {
    contest_code: contest.contest_code,
    contest_name: contest.contest_name,
    candidate: candidate.candidate,
    qr_votes: candidate.votes,
    db_votes: 0,
  };
}

function flagDbCandidateDiscrepancy(contest: ContestResult, candidate: CandidateVote): Discrepancy {
  return {
    contest_code: contest.contest_code,
    contest_name: contest.contest_name,
    candidate: candidate.candidate,
    qr_votes: 0,
    db_votes: candidate.votes,
  };
}

function flagVoteMismatch(
  contest: ContestResult,
  qrCandidate: CandidateVote,
  dbCandidate: CandidateVote,
): Discrepancy {
  return {
    contest_code: contest.contest_code,
    contest_name: contest.contest_name,
    candidate: qrCandidate.candidate,
    qr_votes: qrCandidate.votes,
    db_votes: dbCandidate.votes,
  };
}
