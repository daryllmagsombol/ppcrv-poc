#!/usr/bin/env python3
"""Generate a synthetic zero-vote results.csv.

Produces a results CSV covering real precincts and real candidates, but with
every VOTES_AMOUNT set to 0. Running the aggregation against this file gives
a "prepared state with visible geography": regions, provinces, municipalities,
barangays and contests all load, yet no votes are counted.

Usage (from the repo root):
    python apps/etl/scripts/generate_zero_vote_results.py --out sample-csv/results-zero.csv
    python apps/etl/scripts/generate_zero_vote_results.py --out sample-csv/results-zero.csv --limit-precincts 200

Then aggregate it (same command as a normal run, plus an alias):
    python apps/etl/scripts/run_aggregation.py sample-csv/results-zero.csv \
        sample-csv/precincts.csv apps/etl/output \
        --candidates sample-csv/candidates.csv --refresh
"""

from __future__ import annotations

import argparse
import csv
from pathlib import Path

HEADER = [
    "PRECINCT_CODE",
    "CONTEST_CODE",
    "CANDIDATE_CODE",
    "PARTY_CODE",
    "VOTES_AMOUNT",
    "TOTALIZATION_ORDER",
    "NUMBER_VOTERS",
    "UNDER_VOTES",
    "OVER_VOTES",
    "RECEPTION_DATE",
]
RECEPTION_DATE = "01-01-2026:00:00:00"


def load_rows(path: Path, limit: int = 0) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    with path.open(newline="", encoding="utf-8-sig") as f:
        for i, row in enumerate(csv.DictReader(f)):
            if limit and i >= limit:
                break
            rows.append(row)
    return rows


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out", type=Path, default=Path("sample-csv/results-zero.csv"),
        help="Output CSV path (default: sample-csv/results-zero.csv)",
    )
    parser.add_argument("--precincts", type=Path, default=Path("sample-csv/precincts.csv"))
    parser.add_argument("--candidates", type=Path, default=Path("sample-csv/candidates.csv"))
    parser.add_argument(
        "--limit-precincts", type=int, default=0,
        help="Keep only the first N precincts to shrink the file (0 = keep all)",
    )
    args = parser.parse_args()

    precinct_rows = load_rows(args.precincts, args.limit_precincts)
    if not precinct_rows:
        raise SystemExit(f"No precincts found in {args.precincts}")

    candidates: dict[str, list[tuple[str, str]]] = {}
    for order, row in enumerate(load_rows(args.candidates)):
        candidates.setdefault(row["CONTEST_CODE"], []).append(
            (row["CANDIDATE_CODE"], order + 1)
        )
    if not candidates:
        raise SystemExit(f"No candidates in {args.candidates}")

    out = args.out
    out.parent.mkdir(parents=True, exist_ok=True)
    rows_written = 0
    with out.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f, quoting=csv.QUOTE_ALL)
        writer.writerow(HEADER)
        for p in precinct_rows:
            voters = int(p.get("REGISTERED_VOTERS") or 0)
            for contest, cand_list in candidates.items():
                for candidate, totalization_order in cand_list:
                    writer.writerow([
                        p["ACM_ID"],
                        contest,
                        candidate,
                        "",
                        "0",                    # VOTES_AMOUNT — zero votes everywhere
                        str(totalization_order),
                        str(voters),            # NUMBER_VOTERS
                        str(voters),            # UNDER_VOTES — nobody voted yet
                        "0",                    # OVER_VOTES
                        RECEPTION_DATE,
                    ])
                    rows_written += 1

    print(f"Wrote {rows_written:,} rows -> {out}")
    print(f"Precincts: {len(precinct_rows):,}, contests: {len(candidates)}, "
          f"candidates: {sum(len(c) for c in candidates.values())}")


if __name__ == "__main__":
    main()
