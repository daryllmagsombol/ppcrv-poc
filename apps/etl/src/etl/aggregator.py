from __future__ import annotations

import os
import time
from pathlib import Path
from typing import Optional

import duckdb

from .models import LevelResult, MultiLevelAggregationResult
from .schema import detect_candidate_column


def _collect_parquet_files(root: Path) -> list[str]:
    """Return sorted list of Parquet files under *root* (recursive glob)."""
    return sorted(str(p) for p in root.rglob("*.parquet"))


LEVEL_CONFIG = [
    ("national", ["contest_code", "candidate_name", "party_code"]),
    ("region", ["contest_code", "reg_name", "candidate_name", "party_code"]),
    (
        "province",
        ["contest_code", "reg_name", "prv_name", "candidate_name", "party_code"],
    ),
    (
        "municipality",
        ["contest_code", "reg_name", "prv_name", "mun_name", "candidate_name", "party_code"],
    ),
    (
        "barangay",
        [
            "contest_code",
            "reg_name",
            "prv_name",
            "mun_name",
            "brgy_name",
            "candidate_name",
            "party_code",
        ],
    ),
    (
        "precinct",
        [
            "contest_code",
            "precinct_code",
            "reg_name",
            "prv_name",
            "mun_name",
            "brgy_name",
            "pollplace",
            "candidate_name",
            "party_code",
        ],
    ),
]


def _join_query(csv_path: str | Path, precincts_path: str | Path, sample: Optional[int] = None, candidates_path: Optional[str | Path] = None) -> str:
    """Return a SQL subquery that joins results with precincts (and, for the
    BARMM CANDIDATE_CODE format, candidates) on the fly."""
    csv_source = (
        f"read_csv_auto('{csv_path}')"
        if sample is None
        else f"(SELECT * FROM read_csv_auto('{csv_path}') USING SAMPLE {sample} ROWS)"
    )

    if detect_candidate_column(csv_path) == "candidate_code":
        if candidates_path is None:
            raise ValueError(
                "candidates.csv is required when the results CSV uses "
                "CANDIDATE_CODE (BARMM format); pass candidates_path to "
                "aggregate_all_levels()"
            )
        candidate_expr = (
            "COALESCE(c.candidate_name::VARCHAR, r.candidate_code::VARCHAR) "
            "AS candidate_name"
        )
        candidates_join = (
            f"LEFT JOIN read_csv_auto('{candidates_path}') c "
            f"  ON LPAD(r.contest_code::VARCHAR, 8, '0') = LPAD(c.contest_code::VARCHAR, 8, '0') "
            f" AND LPAD(r.candidate_code::VARCHAR, 10, '0') = LPAD(c.candidate_code::VARCHAR, 10, '0')"
        )
    else:
        candidate_expr = "r.candidate_name::VARCHAR AS candidate_name"
        candidates_join = ""

    return (
        f"SELECT "
        f"  r.contest_code::VARCHAR AS contest_code, "
        f"  r.precinct_code::VARCHAR AS precinct_code, "
        f"  {candidate_expr}, "
        f"  r.party_code::VARCHAR AS party_code, "
        f"  CAST(r.votes_amount AS INTEGER) AS votes_amount, "
        f"  CAST(r.over_votes AS INTEGER) AS over_votes, "
        f"  CAST(r.under_votes AS INTEGER) AS under_votes, "
        f"  p.reg_name::VARCHAR AS reg_name, "
        f"  p.prv_name::VARCHAR AS prv_name, "
        f"  p.mun_name::VARCHAR AS mun_name, "
        f"  p.brgy_name::VARCHAR AS brgy_name, "
        f"  p.pollplace::VARCHAR AS pollplace "
        f"FROM {csv_source} r "
        f"LEFT JOIN read_csv_auto('{precincts_path}') p "
        f"  ON LPAD(r.precinct_code::VARCHAR, 8, '0') = LPAD(p.clustered_prec::VARCHAR, 8, '0') "
        f"{candidates_join}"
    )


def aggregate_all_levels(
    csv_path: str | Path,
    precincts_path: str | Path,
    output_dir: str | Path,
    sample: Optional[int] = None,
    candidates_path: Optional[str | Path] = None,
) -> MultiLevelAggregationResult:
    """Read results CSV, join with precinct hierarchy, aggregate at 6 levels.

    Memory-efficient: streams CSV→JOIN→GROUP BY→Parquet without staging tables.
    Each level is processed independently, dropping intermediate state after COPY.
    """
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    # temp_directory: defaults to <output_dir>/_duckdb_temp (matches the
    # USE.md local-dev contract). Override via DUCKDB_TEMP_DIR for the in-cloud
    # ETL task — Fargate's ephemeral SSD (/tmp) is ~30x lower latency than EFS
    # for DuckDB spill. NOT touching it kept the 24M-row aggregation >25min
    # vs the 1m40s local-dev benchmark (per USE.md).
    temp_dir = Path(os.environ.get("DUCKDB_TEMP_DIR", str(output_dir / "_duckdb_temp")))
    temp_dir.mkdir(parents=True, exist_ok=True)

    results: dict[str, LevelResult] = {}

    for level_name, group_cols in LEVEL_CONFIG:
        level_dir = output_dir / level_name
        level_dir.mkdir(parents=True, exist_ok=True)
        level_start = time.monotonic()
        print(f"[aggregator] level={level_name} start (cols={group_cols})", flush=True)

        # Fresh connection per level to avoid accumulating memory
        con = duckdb.connect()
        try:
            # memory_limit: default 6GB (USE.md local-dev contract). The 24M-row
            # barangay GROUP BY at 4 threads exceeded 6GB in-cloud (OOM), so the
            # task def overrides DUCKDB_MEMORY_LIMIT=7GB while the write runs
            # single-threaded (DUCKDB_WRITE_THREADS=1) to keep the file count low.
            memory_limit = os.environ.get("DUCKDB_MEMORY_LIMIT", "6GB")
            con.execute(f"SET memory_limit='{memory_limit.replace(chr(39), chr(39) * 2)}'")
            # threads: default 1 for the Hive-partitioned COPY — DuckDB writes
            # "one file per thread per directory", so higher thread counts
            # multiply the Parquet file count (the cloud sync bottleneck)
            # without speeding the CSV-read/JOIN-bound aggregation.
            con.execute(f"SET threads={int(os.environ.get('DUCKDB_WRITE_THREADS', '1'))}")
            con.execute("SET preserve_insertion_order=false")
            con.execute(f"SET temp_directory='{str(temp_dir).replace(chr(39), chr(39)*2)}'")
            # partitioned_write_max_open_files defaults to 100; with ~5,645
            # contest_code partitions DuckDB rotates through a 100-file window
            # and fragments each partition into many data_N.parquet files.
            # ORDER BY contest_code below keeps each partition contiguous, and
            # raising this ceiling ensures it is flushed to exactly one file.
            con.execute(
                f"SET partitioned_write_max_open_files="
                f"{int(os.environ.get('DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES', '100000'))}"
            )

            select_exprs = ", ".join(group_cols)
            join_source = _join_query(csv_path, precincts_path, sample, candidates_path)

            agg_and_copy_sql = (
                f"COPY ("
                f"  SELECT {select_exprs}, "
                f"    SUM(votes_amount) AS total_votes, "
                f"    SUM(over_votes) AS total_over_votes, "
                f"    SUM(under_votes) AS total_under_votes "
                f"  FROM ({join_source}) sub "
                f"  GROUP BY {', '.join(group_cols)}"
                f"  ORDER BY contest_code"
                f") TO '{level_dir}' "
                f"(FORMAT PARQUET, PARTITION_BY contest_code)"
            )
            copy_start = time.monotonic()
            con.execute(agg_and_copy_sql)
            copy_elapsed = time.monotonic() - copy_start
            print(f"[aggregator] level={level_name} COPY+GROUP_BY took {copy_elapsed:.2f}s", flush=True)

            # Compute stats from the written Parquet files
            parquet_files = _collect_parquet_files(level_dir)
            stats_start = time.monotonic()
            if parquet_files:
                stats = con.execute(
                    f"SELECT "
                    f"  COUNT(*) AS row_count, "
                    f"  CAST(COALESCE(SUM(total_votes), 0) AS BIGINT) AS total_votes, "
                    f"  CAST(COALESCE(SUM(total_over_votes), 0) AS BIGINT) AS total_over_votes, "
                    f"  CAST(COALESCE(SUM(total_under_votes), 0) AS BIGINT) AS total_under_votes "
                    f"FROM read_parquet('{level_dir}/**/*.parquet')"
                ).fetchone()
            else:
                stats = (0, 0, 0, 0)
            stats_elapsed = time.monotonic() - stats_start
            print(f"[aggregator] level={level_name} stats({len(parquet_files)} files) took {stats_elapsed:.2f}s rows={stats[0]} votes={stats[1]}", flush=True)

            results[level_name] = LevelResult(
                total_votes=stats[1],
                total_over_votes=stats[2],
                total_under_votes=stats[3],
                row_count=stats[0],
                output_files=parquet_files,
            )

            level_total = time.monotonic() - level_start
            print(f"[aggregator] level={level_name} DONE total {level_total:.2f}s", flush=True)

        finally:
            con.close()

    return MultiLevelAggregationResult(levels=results)
