from pathlib import Path
import pyarrow.parquet as pq

import pytest

from src.etl.aggregator import aggregate_all_levels


FIXTURES = Path(__file__).parent / "fixtures"


def test_multi_level_sums_match(tmp_path: Path):
    """Verify that national total == sum of region totals for each contest."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    assert "national" in result.levels
    assert "region" in result.levels
    assert "province" in result.levels
    assert "municipality" in result.levels
    assert "barangay" in result.levels
    assert "precinct" in result.levels

    # total_votes across all rows = 150+100+200+180+90+250+200+120+300+50 = 1640
    assert result.levels["national"].total_votes == 1640


def test_level_hierarchy_rollup(tmp_path: Path):
    """Verify rollup: precinct sums -> barangay -> municipality -> province -> region -> national."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    national = result.levels["national"].total_votes
    assert result.levels["region"].total_votes == national
    assert result.levels["province"].total_votes == national
    assert result.levels["municipality"].total_votes == national
    assert result.levels["barangay"].total_votes == national
    assert result.levels["precinct"].total_votes == national


def test_level_partitions_valid(tmp_path: Path):
    """Each level writes valid partitioned Parquet with correct columns."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    for level_name, level_result in result.levels.items():
        assert len(level_result.output_files) > 0
        for f in level_result.output_files:
            pf = pq.ParquetFile(f)
            table = pf.read()
            assert table.num_rows > 0
            cols = table.column_names
            assert "contest_code" not in cols  # partition column, not in file
            assert "total_votes" in cols


def test_level_geographic_columns(tmp_path: Path):
    """Each level has the right geographic columns."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    for lvl, geo_cols in [
        ("national", []),
        ("region", ["reg_name"]),
        ("province", ["reg_name", "prv_name"]),
        ("municipality", ["reg_name", "prv_name", "mun_name"]),
        ("barangay", ["reg_name", "prv_name", "mun_name", "brgy_name"]),
        ("precinct", ["reg_name", "prv_name", "mun_name", "brgy_name", "pollplace"]),
    ]:
        level = result.levels[lvl]
        assert level.row_count > 0, f"{lvl} has no rows"
        pf = pq.ParquetFile(level.output_files[0])
        table = pf.read()
        for col in geo_cols:
            assert col in table.column_names, f"{lvl} missing column {col}"


def test_sample_mode(tmp_path: Path):
    """Sampling produces a subset with correct structure."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
        sample=5,
    )

    assert "national" in result.levels
    assert len(result.levels["national"].output_files) > 0


def test_empty_csv(tmp_path: Path):
    """Empty CSV produces zero-row output for all levels."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "edge.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    for level in result.levels.values():
        assert level.total_votes == 0
        assert level.row_count == 0


def test_unmatched_precincts(tmp_path: Path):
    """Precinct codes not in precincts CSV get NULL geography but still appear."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "real-sample.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    # All 4 rows have 10010001 which doesn't match any CLUSTERED_PREC
    # They should be grouped under NULL geographic fields
    assert result.levels["national"].total_votes == 883
    assert result.levels["region"].total_votes == 883


def test_candidate_code_join_resolves_names(tmp_path: Path):
    """BARMM-format results (CANDIDATE_CODE) resolve candidate_name via candidates.csv."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "results-code.csv",
        precincts_path=FIXTURES / "precincts.csv",
        candidates_path=FIXTURES / "candidates-code.csv",
        output_dir=tmp_path,
    )

    assert result.levels["national"].total_votes == 60

    pf = pq.ParquetFile(result.levels["national"].output_files[0])
    table = pf.read()
    assert "candidate_name" in table.column_names
    names = set(table.to_pydict()["candidate_name"])
    assert names == {"ALPHA", "BRAVO", "CHARLIE"}


def test_candidate_code_requires_candidates_path(tmp_path: Path):
    """BARMM-format results without candidates.csv must fail loudly."""
    with pytest.raises(ValueError):
        aggregate_all_levels(
            csv_path=FIXTURES / "results-code.csv",
            precincts_path=FIXTURES / "precincts.csv",
            output_dir=tmp_path,
        )


def test_candidate_code_join_restores_leading_zero(tmp_path: Path):
    """District candidate codes read as BIGINT lose leading zeros; the join
    must LPAD them back so names resolve (BARMM region-07 district codes)."""
    result = aggregate_all_levels(
        csv_path=FIXTURES / "results-code-leading-zero.csv",
        precincts_path=FIXTURES / "precincts.csv",
        candidates_path=FIXTURES / "candidates-code-leading-zero.csv",
        output_dir=tmp_path,
    )

    assert result.levels["national"].total_votes == 5
    names = set(
        pq.ParquetFile(result.levels["national"].output_files[0])
        .read()
        .to_pydict()["candidate_name"]
    )
    assert names == {"DELTA"}


def test_memory_limit_env_override(monkeypatch, tmp_path: Path):
    """DUCKDB_MEMORY_LIMIT overrides the aggregator's memory_limit (default 6GB)."""
    import src.etl.aggregator as agg

    executed: list[str] = []

    class FakeConn:
        def execute(self, sql: str):
            executed.append(sql)
            return self

        def close(self) -> None:
            pass

    monkeypatch.setattr(agg.duckdb, "connect", lambda: FakeConn())
    monkeypatch.setenv("DUCKDB_MEMORY_LIMIT", "7GB")
    monkeypatch.delenv("DUCKDB_THREADS", raising=False)

    agg.aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    memory_sets = [s for s in executed if "SET memory_limit=" in s]
    assert memory_sets, "no SET memory_limit executed"
    assert all("7GB" in s for s in memory_sets)


def test_partitioned_write_knobs_and_order_by(monkeypatch, tmp_path: Path):
    """COPY uses ORDER BY contest_code + env-driven write threads and
    partitioned_write_max_open_files to emit one file per partition."""
    import src.etl.aggregator as agg

    executed: list[str] = []

    class FakeConn:
        def execute(self, sql: str):
            executed.append(sql)
            return self

        def close(self) -> None:
            pass

    monkeypatch.setattr(agg.duckdb, "connect", lambda: FakeConn())
    monkeypatch.setenv("DUCKDB_WRITE_THREADS", "1")
    monkeypatch.setenv("DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES", "100000")
    monkeypatch.delenv("DUCKDB_MEMORY_LIMIT", raising=False)

    agg.aggregate_all_levels(
        csv_path=FIXTURES / "multiple.csv",
        precincts_path=FIXTURES / "precincts.csv",
        output_dir=tmp_path,
    )

    assert any("SET threads=1" in s for s in executed)
    assert any("SET partitioned_write_max_open_files=100000" in s for s in executed)
    copies = [s for s in executed if s.startswith("COPY (")]
    assert copies, "no COPY executed"
    assert all("ORDER BY contest_code" in s for s in copies)

def test_precinct_level_keeps_per_clustered_precinct_rows(tmp_path: Path):
    """Precincts sharing one poll place must NOT be merged at the precinct level.

    /compare needs vote counts per PRECINCT_CODE (clustered precinct), not per
    voting center, so the precinct level must emit a `precinct_code` column and
    keep one row-group per clustered precinct.
    """
    result = aggregate_all_levels(
        csv_path=FIXTURES / "clustered.csv",
        precincts_path=FIXTURES / "clustered_precincts.csv",
        output_dir=tmp_path,
    )

    import duckdb

    con = duckdb.connect()
    rows = con.execute(
        f"SELECT precinct_code, total_votes "
        f"FROM read_parquet('{tmp_path}/precinct/**/*.parquet', union_by_name=true) "
        f"ORDER BY precinct_code"
    ).fetchall()
    con.close()

    assert rows == [
        ("001-A", 10),
        ("002-B", 15),
        ("002-C", 12),
    ]
