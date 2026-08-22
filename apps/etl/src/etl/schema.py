from __future__ import annotations

import csv
from pathlib import Path


def detect_candidate_column(csv_path: str | Path) -> str:
    """Return the candidate-identifying column present in a results CSV header.

    Legacy results.csv files embed the candidate's name inline in the
    ``CANDIDATE_NAME`` column. The BARMM dataset instead stores a
    ``CANDIDATE_CODE`` foreign key that must be resolved against
    ``candidates.csv``.

    Returns ``"candidate_code"`` or ``"candidate_name"``.
    """
    with open(csv_path, newline="", encoding="utf-8-sig") as f:
        header = next(csv.reader(f), [])
    normalized = {col.strip().lower() for col in header}
    if "candidate_code" in normalized:
        return "candidate_code"
    return "candidate_name"
