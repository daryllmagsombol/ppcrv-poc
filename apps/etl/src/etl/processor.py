from __future__ import annotations

from pathlib import Path

import duckdb

from .models import AggregationResult
from .schema import detect_candidate_column


def _collect_parquet_files(root: Path) -> list[str]:
    """Return sorted list of Parquet files under *root* (recursive glob)."""
    return sorted(str(p) for p in root.rglob("*.parquet"))


def parse_and_aggregate(
    csv_path: str | Path,
    output_dir: str | Path,
    partition_by: str = "contest_code",
    candidates_path: str | Path | None = None,
) -> AggregationResult:
    csv_path_str = str(csv_path)
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)

    con = duckdb.connect()
    try:
        # 1. Load CSV once into a materialised table
        con.execute(
            f"CREATE TABLE raw_data AS "
            f"SELECT * FROM read_csv_auto('{csv_path_str}')"
        )

        # 2. Aggregate once — after this, raw data is no longer needed.
        # The BARMM CANDIDATE_CODE format resolves the candidate name via
        # candidates.csv so the Parquet schema stays `candidate_name`.
        if detect_candidate_column(csv_path_str) == "candidate_code":
            if candidates_path is None:
                raise ValueError(
                    "candidates.csv is required when the results CSV uses "
                    "CANDIDATE_CODE (BARMM format); pass candidates_path to "
                    "parse_and_aggregate()"
                )
            candidate_expr = (
                "COALESCE(c.candidate_name::VARCHAR, r.candidate_code::VARCHAR)"
            )
            candidates_join = (
                f"LEFT JOIN read_csv_auto('{candidates_path}') c "
                f"  ON LPAD(r.contest_code::VARCHAR, 8, '0') = LPAD(c.contest_code::VARCHAR, 8, '0') "
                f" AND LPAD(r.candidate_code::VARCHAR, 10, '0') = LPAD(c.candidate_code::VARCHAR, 10, '0')"
            )
        else:
            candidate_expr = "r.candidate_name::VARCHAR"
            candidates_join = ""

        con.execute(
            "CREATE TABLE agg_data AS "
            "SELECT "
            "r.precinct_code::VARCHAR AS precinct_code, "
            "r.contest_code::VARCHAR AS contest_code, "
            f"{candidate_expr} AS candidate_name, "
            "r.party_code::VARCHAR AS party_code, "
            "SUM(CAST(r.votes_amount AS INTEGER)) AS total_votes, "
            "SUM(CAST(r.over_votes AS INTEGER)) AS total_over_votes, "
            "SUM(CAST(r.under_votes AS INTEGER)) AS total_under_votes "
            "FROM raw_data r "
            f"{candidates_join} "
            "GROUP BY r.precinct_code, r.contest_code, "
            f"{candidate_expr}, r.party_code"
        )

        # 3. Collect summary totals from the aggregated table
        stats = con.execute(
            "SELECT "
            "COUNT(DISTINCT precinct_code) AS precinct_count, "
            "COUNT(DISTINCT contest_code) AS contest_count, "
            "COALESCE(SUM(total_votes), 0) AS total_votes "
            "FROM agg_data"
        ).fetchone()

        # Graceful empty-data path (header-only CSV, etc.)
        if stats[0] == 0:
            return AggregationResult()

        # 4. Single-pass partitioned Parquet write — DuckDB handles the loop
        con.execute(
            f"COPY agg_data TO '{output_dir}' "
            f"(FORMAT PARQUET, PARTITION_BY {partition_by})"
        )

        # 5. Collect what was written
        output_files = _collect_parquet_files(output_dir)

        return AggregationResult(
            total_votes=stats[2],
            precinct_count=stats[0],
            contest_count=stats[1],
            output_files=output_files,
        )
    finally:
        con.close()