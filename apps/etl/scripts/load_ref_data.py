#!/usr/bin/env python3
"""Load reference data CSVs into a Postgres database.

Usage:
    python3 scripts/load_ref_data.py                         # skip if already loaded (local CSVs)
    python3 scripts/load_ref_data.py --fresh                 # drop + reload (local CSVs)
    python3 scripts/load_ref_data.py --from-s3 s3://<bucket>/ref/   # download 4 CSVs from S3 then load
    python3 scripts/load_ref_data.py --from-s3 s3://<bucket>/ref/ --fresh
"""

from __future__ import annotations

import argparse
import csv
import os
import tempfile
from pathlib import Path

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    # python-dotenv is not installed in the ETL container (env vars come
    # from the ECS task definition); the import is purely a local-dev
    # convenience, so a missing dotenv must not break the script.
    pass

import psycopg2

REF_CSV_FILES = ("parties.csv", "contest.csv", "precincts.csv", "candidates.csv")
# results.csv is not loaded into any table, but its TOTALIZATION_ORDER column
# defines ref_candidates.position — the ballot position that VCM receipt QR
# codes point at.
RESULTS_CSV = "results.csv"
S3_DOWNLOAD_FILES = REF_CSV_FILES + (RESULTS_CSV,)
BASE = Path(__file__).resolve().parent.parent.parent.parent / "sample-csv"
CONN_STR = (
    f"host={os.environ.get('PGHOST', 'localhost')} "
    f"dbname={os.environ.get('PGDATABASE', 'ppcrv_local')} "
    f"user={os.environ.get('PGUSER', os.environ.get('USER', 'daryllmagsombol'))}"
)

CREATE_SQL = """
CREATE TABLE IF NOT EXISTS ref_parties (
    parties_code TEXT PRIMARY KEY,
    parties_name TEXT NOT NULL,
    parties_alias TEXT
);

CREATE TABLE IF NOT EXISTS ref_contests (
    contest_code TEXT PRIMARY KEY,
    contest_name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ref_precincts (
    acm_id TEXT PRIMARY KEY,
    reg_name TEXT,
    prv_name TEXT,
    mun_name TEXT,
    brgy_name TEXT,
    pollplace TEXT,
    clustered_prec TEXT,
    registered_voters INTEGER,
    validation_status VARCHAR(20) DEFAULT 'No'
);

CREATE TABLE IF NOT EXISTS ref_candidates (
    position INTEGER NOT NULL,
    contest_code TEXT REFERENCES ref_contests(contest_code),
    candidate_code TEXT NOT NULL,
    candidate_name TEXT NOT NULL,
    parties_code TEXT REFERENCES ref_parties(parties_code),
    PRIMARY KEY (contest_code, candidate_code)
);
"""

DROP_SQL = """
DROP TABLE IF EXISTS ref_candidates CASCADE;
DROP TABLE IF EXISTS ref_precincts CASCADE;
DROP TABLE IF EXISTS ref_contests CASCADE;
DROP TABLE IF EXISTS ref_parties CASCADE;
"""


def parse_s3_prefix(s3_prefix: str) -> tuple[str, str]:
    without_scheme = s3_prefix[len("s3://"):] if s3_prefix.startswith("s3://") else s3_prefix
    without_scheme = without_scheme.lstrip("/")
    bucket, _, key_prefix = without_scheme.partition("/")
    if not key_prefix:
        key_prefix = ""
    elif not key_prefix.endswith("/"):
        key_prefix = key_prefix + "/"
    return bucket, key_prefix


def download_ref_from_s3(s3_prefix: str) -> Path:
    import boto3

    bucket, key_prefix = parse_s3_prefix(s3_prefix)
    dest_dir = Path(tempfile.mkdtemp(prefix="ref_csvs_"))
    s3 = boto3.client("s3")
    for filename in S3_DOWNLOAD_FILES:
        local_path = dest_dir / filename
        s3.download_file(bucket, key_prefix + filename, str(local_path))
    print(f"Downloaded {len(S3_DOWNLOAD_FILES)} CSVs from s3://{bucket}/{key_prefix} -> {dest_dir}")
    return dest_dir


def build_totalization_order_map(results_csv: Path) -> dict[tuple[str, str], int]:
    """Map (CONTEST_CODE, CANDIDATE_CODE) -> TOTALIZATION_ORDER from results.csv.

    VCM receipt QR codes key candidate votes by totalization order, so this
    is the authoritative source for ref_candidates.position. Falls back to
    an empty map (CSV row order) when the file cannot be read.
    """
    order_map: dict[tuple[str, str], int] = {}
    conflicts = 0
    try:
        f = open(results_csv, newline="")
    except OSError as exc:
        print(
            f"WARNING: cannot read {results_csv} ({exc}); "
            "ref_candidates.position will fall back to candidates.csv row order"
        )
        return order_map

    with f:
        for row in csv.DictReader(f):
            raw_order = (row.get("TOTALIZATION_ORDER") or "").strip()
            if not raw_order:
                continue
            try:
                order = int(raw_order)
            except ValueError:
                continue
            key = (
                (row.get("CONTEST_CODE") or "").strip(),
                (row.get("CANDIDATE_CODE") or "").strip(),
            )
            existing = order_map.get(key)
            if existing is None:
                order_map[key] = order
            elif existing != order:
                # Per-sample data each candidate always carries the same
                # order across precincts; keep the first value seen.
                conflicts += 1
    if conflicts:
        print(
            f"WARNING: {conflicts} rows had a TOTALIZATION_ORDER conflicting "
            "with the first-seen value; kept the first-seen value"
        )
    return order_map


def load_csv_to_table(conn, table: str, csv_path: Path, totalization_order: dict | None = None):
    with open(csv_path, newline="") as f:
        reader = csv.DictReader(f)
        csv_cols = list(reader.fieldnames)
        if not csv_cols:
            return 0

        cols = ["position"] + csv_cols if table == "ref_candidates" else csv_cols
        placeholders = ", ".join(["%s"] * len(cols))
        columns = ", ".join(cols)
        sql = f"INSERT INTO {table} ({columns}) VALUES ({placeholders})"
        null_cols = {"PARTIES_CODE"} if table == "ref_candidates" else set()

        rows = []
        row_order = 0
        prev_contest = None
        fallback_count = 0

        for row in reader:
            values = []

            if table == "ref_candidates":
                contest = row.get("CONTEST_CODE", "")
                if contest != prev_contest:
                    row_order = 0
                    prev_contest = contest
                row_order += 1

                mapped = None
                if totalization_order:
                    mapped = totalization_order.get((contest, row.get("CANDIDATE_CODE", "")))
                if mapped is not None:
                    position = mapped
                else:
                    # Fallback: no results.csv entry for this candidate —
                    # use the row order within the contest.
                    position = row_order
                    fallback_count += 1
                values.append(position)

            for c in csv_cols:
                val = row.get(c, "")
                if table == "ref_candidates" and c in null_cols and not val.strip():
                    values.append(None)
                else:
                    values.append(val)

            rows.append(tuple(values))

        if fallback_count:
            print(
                f"WARNING: {fallback_count} candidate(s) in {csv_path.name} have no "
                f"{RESULTS_CSV} TOTALIZATION_ORDER entry; used candidates.csv row order"
            )

        if rows:
            with conn.cursor() as cur:
                cur.executemany(sql, rows)
            conn.commit()
    return len(rows)


def already_loaded(conn) -> bool:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT EXISTS (SELECT FROM information_schema.tables "
            "WHERE table_name = 'ref_parties')"
        )
        if not cur.fetchone()[0]:
            return False
        cur.execute("SELECT COUNT(*) FROM ref_parties")
        return cur.fetchone()[0] > 0


def main():
    parser = argparse.ArgumentParser(
        description="Load reference data CSVs into Postgres"
    )
    parser.add_argument(
        "--fresh",
        action="store_true",
        help="Drop and recreate all tables before loading",
    )
    parser.add_argument(
        "--from-s3",
        metavar="S3_PREFIX",
        dest="from_s3",
        default=None,
        help="s3://<bucket>/<key-prefix>/ to download the ref CSVs "
        "(plus results.csv for TOTALIZATION_ORDER) from "
        "(e.g. s3://ppcrv-etl-bucket/ref/). Defaults to the local sample-csv dir.",
    )
    args = parser.parse_args()

    base = download_ref_from_s3(args.from_s3) if args.from_s3 else BASE

    conn = psycopg2.connect(CONN_STR)

    if args.fresh:
        with conn.cursor() as cur:
            cur.execute(DROP_SQL)
        conn.commit()
        with conn.cursor() as cur:
            cur.execute(CREATE_SQL)
        conn.commit()
        print("Recreated tables (--fresh)")
    elif already_loaded(conn):
        conn.close()
        print("Reference data already loaded (use --fresh to reload)")
        return
    else:
        with conn.cursor() as cur:
            cur.execute(CREATE_SQL)
        conn.commit()
        print("Created tables (first run)")

    totalization_order = build_totalization_order_map(base / RESULTS_CSV)

    counts = {
        "ref_parties": load_csv_to_table(conn, "ref_parties", base / "parties.csv"),
        "ref_contests": load_csv_to_table(conn, "ref_contests", base / "contest.csv"),
        "ref_precincts": load_csv_to_table(conn, "ref_precincts", base / "precincts.csv"),
        "ref_candidates": load_csv_to_table(
            conn, "ref_candidates", base / "candidates.csv", totalization_order
        ),
    }

    conn.close()
    print("Loaded rows:")
    for table, count in counts.items():
        print(f"  {table}: {count}")


if __name__ == "__main__":
    main()