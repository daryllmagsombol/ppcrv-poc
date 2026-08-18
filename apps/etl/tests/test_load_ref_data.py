import sys
import types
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

    calls = []
    monkeypatch.setattr(
        load_ref_data,
        "load_csv_to_table",
        lambda conn, table, csv_path: calls.append((table, csv_path)) or 0,
    )

    load_ref_data.main()

    PSYCOPG2_STUB.connect.assert_called_once()
    _active_s3().download_file.assert_not_called()

    assert len(calls) == 4
    tables = [c[0] for c in calls]
    assert tables == ["ref_parties", "ref_contests", "ref_precincts", "ref_candidates"]
    for _, csv_path in calls:
        assert csv_path == load_ref_data.BASE / csv_path.name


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

    calls = []
    monkeypatch.setattr(
        load_ref_data,
        "load_csv_to_table",
        lambda conn, table, csv_path: calls.append((table, csv_path)) or 0,
    )

    load_ref_data.main()

    dl_mock.assert_called_once_with("s3://test-bucket/ref/")
    assert len(calls) == 4
    for _, csv_path in calls:
        assert csv_path.parent == downloaded_dir


def test_load_ref_data_from_s3_invokes_boto3_download_four_times(monkeypatch):
    s3 = _active_s3()
    s3.reset_mock()
    monkeypatch.setattr(sys, "argv", ["load_ref_data.py"])
    dest = load_ref_data.download_ref_from_s3("s3://test-bucket/ref/")

    assert s3.download_file.call_count == 4
    expected = [
        ("ref/parties.csv", dest / "parties.csv"),
        ("ref/contest.csv", dest / "contest.csv"),
        ("ref/precincts.csv", dest / "precincts.csv"),
        ("ref/candidates.csv", dest / "candidates.csv"),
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