import sys
import types
import csv
from pathlib import Path
from unittest.mock import MagicMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
ETL_DIR = REPO_ROOT / "apps" / "etl"
SCRIPTS_DIR = ETL_DIR / "scripts"


def _install_boto3_stub() -> tuple[types.ModuleType, MagicMock]:
    boto3_stub = types.ModuleType("boto3")
    s3_client = MagicMock(name="s3_client")

    def client(name, region_name=None, **kw):
        if name == "s3":
            return s3_client
        return MagicMock(name=f"{name}_client")

    boto3_stub.client = client
    sys.modules["boto3"] = boto3_stub
    return boto3_stub, s3_client


_install_boto3_stub()


# Regardless of which test module last overwrote sys.modules['boto3']
# (e.g. test_run_etl_job.py installs its own stub), resolve the active S3
# client dynamically so assertions target the mock the script actually used.
def _active_s3():
    return sys.modules["boto3"].client("s3", region_name=None)


def _install_psycopg2_stub() -> tuple[types.ModuleType, MagicMock]:
    psycopg2_stub = types.ModuleType("psycopg2")
    conn = MagicMock(name="psycopg2_conn")
    psycopg2_stub.connect = MagicMock(name="psycopg2.connect", return_value=conn)
    sys.modules["psycopg2"] = psycopg2_stub
    return psycopg2_stub, conn


PSYCOPG2_STUB, CONN = _install_psycopg2_stub()


if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))


import load_ref_data  # noqa: E402  (after stubs in sys.modules)


def _reset_conn():
    CONN.reset_mock()
    cursor = MagicMock(name="cursor")
    cursor.__enter__.return_value = cursor
    cursor.__exit__.return_value = False
    CONN.cursor.return_value = cursor
    return cursor


@pytest.fixture
def fresh_cursor():
    return _reset_conn()


def test_load_ref_data_local_path_default(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["load_ref_data.py"])
    cursor = _reset_conn()
    cursor.fetchone.return_value = [0]

    map_mock = MagicMock(name="build_totalization_order_map", return_value={})
    monkeypatch.setattr(load_ref_data, "build_totalization_order_map", map_mock)

    calls = []
    monkeypatch.setattr(
        load_ref_data,
        "load_csv_to_table",
        lambda *a, **kw: calls.append((a[1], a[2], a[3] if len(a) > 3 else kw.get("totalization_order"))) or 0,
    )

    load_ref_data.main()

    PSYCOPG2_STUB.connect.assert_called_once()
    _active_s3().download_file.assert_not_called()
    map_mock.assert_called_once_with(load_ref_data.BASE / load_ref_data.RESULTS_CSV)

    assert len(calls) == 4
    tables = [c[0] for c in calls]
    assert tables == ["ref_parties", "ref_contests", "ref_precincts", "ref_candidates"]
    for _, csv_path, _ in calls:
        assert csv_path == load_ref_data.BASE / csv_path.name
    # The totalization-order map must reach the ref_candidates loader only
    cand_calls = [c for c in calls if c[0] == "ref_candidates"]
    assert cand_calls[0][2] == {}
    assert all(c[2] is None for c in calls if c[0] != "ref_candidates")


def test_load_ref_data_from_s3_downloads_four_csvs(monkeypatch, tmp_path):
    monkeypatch.setattr(
        sys, "argv", ["load_ref_data.py", "--from-s3", "s3://test-bucket/ref/"]
    )
    cursor = _reset_conn()
    cursor.fetchone.return_value = [0]

    downloaded_dir = tmp_path / "s3_ref_dl"
    downloaded_dir.mkdir()
    dl_mock = MagicMock(name="download_ref_from_s3", return_value=downloaded_dir)
    monkeypatch.setattr(load_ref_data, "download_ref_from_s3", dl_mock)
    monkeypatch.setattr(
        load_ref_data, "build_totalization_order_map", MagicMock(return_value={})
    )

    calls = []
    monkeypatch.setattr(
        load_ref_data,
        "load_csv_to_table",
        lambda *a, **kw: calls.append((a[1], a[2])) or 0,
    )

    load_ref_data.main()

    dl_mock.assert_called_once_with("s3://test-bucket/ref/")
    assert len(calls) == 4
    for _, csv_path in calls:
        assert csv_path.parent == downloaded_dir


def test_load_ref_data_from_s3_invokes_boto3_download_five_times(monkeypatch):
    s3 = _active_s3()
    s3.reset_mock()
    monkeypatch.setattr(sys, "argv", ["load_ref_data.py"])
    dest = load_ref_data.download_ref_from_s3("s3://test-bucket/ref/")

    assert s3.download_file.call_count == 5
    expected = [
        ("ref/parties.csv", dest / "parties.csv"),
        ("ref/contest.csv", dest / "contest.csv"),
        ("ref/precincts.csv", dest / "precincts.csv"),
        ("ref/candidates.csv", dest / "candidates.csv"),
        ("ref/results.csv", dest / "results.csv"),
    ]
    seen = [(c.args[1], Path(c.args[2])) for c in s3.download_file.call_args_list]
    for key, local in expected:
        assert (key, local) in seen
    for c in s3.download_file.call_args_list:
        assert c.args[0] == "test-bucket"


def test_load_ref_data_fresh_drops_and_creates(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["load_ref_data.py", "--fresh"])
    cursor = _reset_conn()
    executed_sql = []
    cursor.execute.side_effect = lambda sql, *a, **kw: executed_sql.append(sql)

    monkeypatch.setattr(load_ref_data, "load_csv_to_table", lambda *a, **kw: 0)

    load_ref_data.main()

    assert load_ref_data.DROP_SQL in executed_sql
    assert load_ref_data.CREATE_SQL in executed_sql
    drop_idx = executed_sql.index(load_ref_data.DROP_SQL)
    create_idx = executed_sql.index(load_ref_data.CREATE_SQL)
    assert drop_idx < create_idx


def test_load_ref_data_skip_if_already_loaded(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["load_ref_data.py"])
    cursor = _reset_conn()
    cursor.fetchone.side_effect = [[True], [5]]

    insert_calls = []
    monkeypatch.setattr(
        load_ref_data,
        "load_csv_to_table",
        lambda *a, **kw: insert_calls.append(a) or 0,
    )

    load_ref_data.main()

    CONN.close.assert_called_once()
    assert insert_calls == []
    cursor.execute.assert_any_call(
        "SELECT EXISTS (SELECT FROM information_schema.tables "
        "WHERE table_name = 'ref_parties')"
    )


def test_load_ref_data_parse_s3_prefix():
    assert load_ref_data.parse_s3_prefix("s3://bucket/ref/") == ("bucket", "ref/")
    assert load_ref_data.parse_s3_prefix("s3://bucket/ref") == ("bucket", "ref/")
    assert load_ref_data.parse_s3_prefix("s3://bucket/") == ("bucket", "")


def test_dotenv_import_is_optional(monkeypatch):
    # Simulate python-dotenv being absent: forcing sys.modules['dotenv'] = None
    # makes `from dotenv import load_dotenv` raise ImportError during import.
    monkeypatch.setitem(sys.modules, "dotenv", None)

    import importlib

    mod = importlib.import_module("load_ref_data")
    importlib.reload(mod)
    assert mod.BASE == load_ref_data.BASE
    assert hasattr(mod, "download_ref_from_s3")


def _write_csv(path: Path, header: list[str], rows: list[list[str]]):
    with open(path, "w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(header)
        writer.writerows(rows)


RESULTS_CSV = "results.csv"
RESULTS_HEADER = ["PRECINCT_CODE", "CONTEST_CODE", "CANDIDATE_CODE",
                  "TOTALIZATION_ORDER", "VOTES_AMOUNT"]
CANDS_HEADER = ["CONTEST_CODE", "CANDIDATE_CODE", "CANDIDATE_NAME", "PARTIES_CODE"]


def test_build_totalization_order_map_extracts_orders(tmp_path):
    results = tmp_path / RESULTS_CSV
    _write_csv(results, RESULTS_HEADER, [
        ["70080006", "01295000", "9500120001", "7", "0"],
        ["70080006", "01295000", "9500120002", "9", "0"],
        ["70080006", "01395000", "9500120001", "2", "5"],
    ])

    order_map = load_ref_data.build_totalization_order_map(results)

    assert order_map == {
        ("01295000", "9500120001"): 7,
        ("01295000", "9500120002"): 9,
        ("01395000", "9500120001"): 2,
    }


def test_build_totalization_order_map_keeps_first_on_conflict(tmp_path):
    results = tmp_path / RESULTS_CSV
    _write_csv(results, RESULTS_HEADER, [
        ["P1", "01295000", "A", "4", "0"],
        ["P2", "01295000", "A", "6", "3"],
    ])

    order_map = load_ref_data.build_totalization_order_map(results)

    assert order_map == {("01295000", "A"): 4}


def test_build_totalization_order_map_missing_file_returns_empty(tmp_path):
    order_map = load_ref_data.build_totalization_order_map(tmp_path / "nope.csv")
    assert order_map == {}


def test_load_candidates_position_follows_totalization_order(tmp_path):
    """candidates.csv row order differs from TOTALIZATION_ORDER on purpose."""
    results = tmp_path / RESULTS_CSV
    _write_csv(results, RESULTS_HEADER, [
        ["P1", "01295000", "C1", "3", "0"],
        ["P1", "01295000", "C2", "1", "0"],
        ["P1", "01295000", "C3", "2", "0"],
    ])
    candidates = tmp_path / "candidates.csv"
    _write_csv(candidates, CANDS_HEADER, [
        ["01295000", "C1", "ABOT", ""],
        ["01295000", "C2", "BAPA", ""],
        ["01295000", "C3", "BEST PARTY", ""],
    ])

    cursor = _reset_conn()
    order_map = load_ref_data.build_totalization_order_map(results)

    count = load_ref_data.load_csv_to_table(
        CONN, "ref_candidates", candidates, order_map
    )

    assert count == 3
    sql, rows = cursor.executemany.call_args.args
    # values tuple: (position, CONTEST_CODE, CANDIDATE_CODE, CANDIDATE_NAME, PARTIES_CODE)
    positions = {r[2]: r[0] for r in rows}
    assert positions == {"C1": 3, "C2": 1, "C3": 2}


def test_load_candidates_falls_back_to_row_order_when_unmapped(tmp_path, capsys):
    candidates = tmp_path / "candidates.csv"
    _write_csv(candidates, CANDS_HEADER, [
        ["01295000", "C1", "ABOT", ""],
        ["01295000", "C2", "BAPA", ""],
        ["01495000", "D1", "SECTORAL", ""],
    ])

    cursor = _reset_conn()
    count = load_ref_data.load_csv_to_table(CONN, "ref_candidates", candidates, {})

    assert count == 3
    _, rows = cursor.executemany.call_args.args
    assert [r[0] for r in rows] == [1, 2, 1]
    out = capsys.readouterr().out
    assert "WARNING" in out and "row order" in out


def test_load_candidates_missing_results_file_falls_back(tmp_path, capsys):
    candidates = tmp_path / "candidates.csv"
    _write_csv(candidates, CANDS_HEADER, [["01295000", "C1", "ABOT", ""]])

    cursor = _reset_conn()
    order_map = load_ref_data.build_totalization_order_map(tmp_path / "absent.csv")

    count = load_ref_data.load_csv_to_table(CONN, "ref_candidates", candidates, order_map)

    assert count == 1
    _, rows = cursor.executemany.call_args.args
    assert rows[0][0] == 1