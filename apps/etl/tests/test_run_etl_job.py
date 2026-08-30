import json
import sys
import threading
import time
import types
from pathlib import Path
from unittest.mock import MagicMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
ETL_DIR = REPO_ROOT / "apps" / "etl"
SCRIPTS_DIR = ETL_DIR / "scripts"


def _install_boto3_stub() -> tuple[types.ModuleType, MagicMock, MagicMock]:
    boto3_stub = types.ModuleType("boto3")
    s3_client = MagicMock(name="s3_client")
    sns_client = MagicMock(name="sns_client")

    def client(name, region_name=None, **kw):
        if name == "s3":
            return s3_client
        if name == "sns":
            return sns_client
        return MagicMock(name=f"{name}_client")

    boto3_stub.client = client
    sys.modules["boto3"] = boto3_stub
    return boto3_stub, s3_client, sns_client


BOTO3_STUB, S3_CLIENT, SNS_CLIENT = _install_boto3_stub()


def _install_redis_stub() -> tuple[types.ModuleType, MagicMock]:
    # Reuse a stub another test module (e.g. test_lambda_trigger) already put in
    # sys.modules: pytest imports every test module before running any test, so
    # a second competing stub would make lazily-importing code (index.handler,
    # PhaseReporter) bind to the wrong client mock at call time. Tests here also
    # monkeypatch-pin sys.modules["redis"] to REDIS_STUB so this file stays
    # order-independent regardless of which stub won collection.
    existing = sys.modules.get("redis")
    if existing is not None and hasattr(existing, "Redis"):
        redis_stub = existing
    else:
        redis_stub = types.ModuleType("redis")
        redis_stub.Redis = MagicMock(name="Redis")
        sys.modules["redis"] = redis_stub
    redis_client = redis_stub.Redis.from_url.return_value
    return redis_stub, redis_client


REDIS_STUB, REDIS_CLIENT = _install_redis_stub()


def _install_psycopg2_stub() -> tuple[types.ModuleType, MagicMock]:
    # Same reuse + pinning rationale as _install_redis_stub (test_load_ref_data
    # installs its own psycopg2 stub).
    existing = sys.modules.get("psycopg2")
    if existing is not None and hasattr(existing, "connect"):
        pg_mod = existing
    else:
        pg_mod = types.ModuleType("psycopg2")
        pg_mod.connect = MagicMock(name="psycopg2.connect")
        sys.modules["psycopg2"] = pg_mod
    pg_conn = pg_mod.connect.return_value
    return pg_mod, pg_conn


PG_STUB, PG_CONN = _install_psycopg2_stub()

if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

AGG_MOD_PATH = "etl.aggregator"


def _install_aggregator_stub() -> MagicMock:
    pkg_etl = types.ModuleType("etl")
    mod = types.ModuleType("etl.aggregator")
    mod.aggregate_all_levels = MagicMock(name="aggregate_all_levels")
    sys.modules.setdefault("etl", pkg_etl)
    sys.modules[AGG_MOD_PATH] = mod
    return mod


AGG_MOD = _install_aggregator_stub()

import run_etl_job  # noqa: E402  (after stubs in sys.modules)


@pytest.fixture
def base_env(monkeypatch):
    monkeypatch.setenv("S3_BUCKET", "etl-bucket")
    monkeypatch.setenv("RESULTS_KEY", "uploads/results.csv")
    monkeypatch.setenv("PRECINCTS_KEY", "uploads/precincts.csv")
    monkeypatch.setenv("REDIS_URL", "redis://red-ish:6379")
    monkeypatch.setenv("PGHOST", "aurora.cluster")
    monkeypatch.setenv("PGDATABASE", "ppcrv")
    monkeypatch.setenv("PGUSER", "etl")
    monkeypatch.setenv("PGPASSWORD", "s3cr3t")
    monkeypatch.delenv("CONTEST_CSV_KEY", raising=False)
    monkeypatch.delenv("CANDIDATES_KEY", raising=False)
    monkeypatch.delenv("PARQUET_BASE_PATH", raising=False)
    monkeypatch.delenv("ETL_VERSION", raising=False)
    monkeypatch.delenv("SNS_TOPIC_ARN", raising=False)
    monkeypatch.delenv("JOB_ID", raising=False)
    monkeypatch.delenv("ETL_CLOUD_MODE", raising=False)

    # Route run_etl_job's lazy `import redis` / `import psycopg2` at the stubs
    # this module asserts on (and restore whatever another test module
    # installed afterwards) so main()-level tests are stub-order-independent.
    monkeypatch.setitem(sys.modules, "redis", REDIS_STUB)
    monkeypatch.setitem(sys.modules, "psycopg2", PG_STUB)

    # main() now creates a PhaseReporter and reports phases to Redis (stubbed),
    # and regenerates contest-names.json from the downloaded /tmp/contest.csv —
    # pre-seed it so the stubbed S3 download doesn't need to be real.
    Path("/tmp/contest.csv").write_text(
        "CONTEST_CODE,CONTEST_NAME\n0000000001,President\n"
    )
    REDIS_CLIENT.reset_mock()
    REDIS_CLIENT.hget.return_value = None
    REDIS_CLIENT.hset.side_effect = None
    PG_CONN.reset_mock()
    PG_CONN.cursor.side_effect = None
    run_etl_job._REPORTER = None


def _make_level_result():
    fake = MagicMock()
    fake.total_votes = 1000
    fake.row_count = 5
    fake.output_files = ["/mnt/parquet/national/contest_code=1/data_0.parquet"]
    return fake


def _simulate_parquet_tree(tmp_path: Path) -> None:
    base = tmp_path / "parquet"
    base.mkdir(parents=True, exist_ok=True)
    for level in run_etl_job.LEVEL_NAMES:
        (base / level / "contest_code=1").mkdir(parents=True, exist_ok=True)
        (base / level / "contest_code=1" / "data_0.parquet").write_bytes(b"PAR1")


def test_missing_required_env_exits_2(monkeypatch, base_env):
    monkeypatch.delenv("S3_BUCKET", raising=False)
    with pytest.raises(SystemExit) as exc:
        run_etl_job.get_config()
    assert exc.value.code == 2


def test_missing_redis_url_exits_2(monkeypatch, base_env):
    monkeypatch.delenv("REDIS_URL", raising=False)
    with pytest.raises(SystemExit) as exc:
        run_etl_job.get_config()
    assert exc.value.code == 2


def test_default_contest_csv_key(monkeypatch, base_env):
    cfg = run_etl_job.get_config()
    assert cfg["contest_csv_key"] == "ref/contest.csv"
    assert cfg["candidates_key"] == "ref/candidates.csv"
    assert cfg["parquet_base_path"] == "/mnt/parquet"
    assert cfg["etl_version"] == "1"


def test_happy_path(monkeypatch, tmp_path, base_env):
    parquet_base = str(tmp_path / "parquet")
    monkeypatch.setenv("PARQUET_BASE_PATH", parquet_base)
    base_path = Path(parquet_base)
    base_path.mkdir(parents=True, exist_ok=True)
    pre_existing = base_path / "national"
    pre_existing.mkdir(parents=True, exist_ok=True)
    (pre_existing / "stale.parquet").write_bytes(b"old")

    S3_CLIENT.reset_mock()
    SNS_CLIENT.reset_mock()
    AGG_MOD.aggregate_all_levels.reset_mock()
    run_result = MagicMock()
    run_result.levels = {lvl: _make_level_result() for lvl in run_etl_job.LEVEL_NAMES}
    AGG_MOD.aggregate_all_levels.return_value = run_result

    run_seed_mock = MagicMock(name="run_seed")
    monkeypatch.setattr(run_etl_job, "run_seed", run_seed_mock)

    AGG_MOD.aggregate_all_levels.side_effect = lambda **kw: _simulate_parquet_tree(tmp_path) or run_result

    with pytest.raises(SystemExit) as exc:
        run_etl_job.main()

    assert exc.value.code == 0

    assert S3_CLIENT.download_file.call_count == 4
    dl = S3_CLIENT.download_file.call_args_list
    keys = sorted(c.args[1] for c in dl)
    assert keys == ["ref/candidates.csv", "ref/contest.csv", "uploads/precincts.csv", "uploads/results.csv"]
    dests = sorted(c.args[2] for c in dl)
    assert dests == ["/tmp/candidates.csv", "/tmp/contest.csv", "/tmp/precincts.csv", "/tmp/results.csv"]

    AGG_MOD.aggregate_all_levels.assert_called_once()
    call_kw = AGG_MOD.aggregate_all_levels.call_args.kwargs
    assert call_kw["csv_path"] == Path("/tmp/results.csv")
    assert call_kw["precincts_path"] == Path("/tmp/precincts.csv")
    assert call_kw["candidates_path"] == Path("/tmp/candidates.csv")
    assert call_kw["output_dir"] == Path(parquet_base)

    assert S3_CLIENT.upload_file.call_count == len(run_etl_job.LEVEL_NAMES)
    upload_keys = [c.args[2] for c in S3_CLIENT.upload_file.call_args_list]
    assert all(k.startswith("parquet/") for k in upload_keys)
    assert "parquet/national/contest_code=1/data_0.parquet" in upload_keys
    S3_CLIENT.delete_objects.assert_not_called()

    run_seed_mock.assert_called_once()
    seed_env = run_seed_mock.call_args.args[0]
    assert seed_env["REDIS_URL"] == "redis://red-ish:6379"
    assert seed_env["PARQUET_BASE_PATH"] == parquet_base
    assert seed_env["CSV_PATH"] == "/tmp/results.csv"
    assert seed_env["CONTEST_NAMES_PATH"] == "/tmp/contest-names.json"
    assert seed_env["ETL_VERSION"] == "1"
    assert seed_env["PGHOST"] == "aurora.cluster"
    assert seed_env["PGPASSWORD"] == "s3cr3t"

    SNS_CLIENT.publish.assert_not_called()


def test_failure_path_publishes_sns_and_exits_1(monkeypatch, tmp_path, base_env):
    monkeypatch.setenv("SNS_TOPIC_ARN", "arn:aws:sns:ap-southeast-1:123:etl-failures")
    monkeypatch.setenv("PARQUET_BASE_PATH", str(tmp_path / "parquet"))

    S3_CLIENT.reset_mock()
    SNS_CLIENT.reset_mock()
    AGG_MOD.aggregate_all_levels.reset_mock()
    AGG_MOD.aggregate_all_levels.side_effect = RuntimeError("aggregate boom")

    run_seed_mock = MagicMock(name="run_seed")
    monkeypatch.setattr(run_etl_job, "run_seed", run_seed_mock)

    S3_CLIENT.download_file.side_effect = None
    S3_CLIENT.download_file.reset_mock()

    with pytest.raises(SystemExit) as exc:
        run_etl_job.main()
    assert exc.value.code == 1

    assert SNS_CLIENT.publish.call_count == 1
    msg = SNS_CLIENT.publish.call_args.kwargs["Message"]
    assert "aggregate boom" in msg
    run_seed_mock.assert_not_called()


def test_failure_path_without_sns_no_publish(monkeypatch, tmp_path, base_env):
    monkeypatch.delenv("SNS_TOPIC_ARN", raising=False)
    monkeypatch.setenv("PARQUET_BASE_PATH", str(tmp_path / "parquet"))

    S3_CLIENT.reset_mock()
    SNS_CLIENT.reset_mock()
    AGG_MOD.aggregate_all_levels.reset_mock()
    AGG_MOD.aggregate_all_levels.side_effect = RuntimeError("aggregate boom")

    monkeypatch.setattr(run_etl_job, "run_seed", MagicMock())

    with pytest.raises(SystemExit) as exc:
        run_etl_job.main()
    assert exc.value.code == 1
    SNS_CLIENT.publish.assert_not_called()


def test_clean_parquet_base_clears_only_level_dirs(tmp_path, base_env):
    base = tmp_path / "parquet"
    base.mkdir()
    for level in run_etl_job.LEVEL_NAMES:
        (base / level / "contest_code=1").mkdir(parents=True)
    (base / "_duckdb_temp").mkdir()
    (base / "operator_blob.bin").write_bytes(b"x")

    run_etl_job.clean_parquet_base(str(base))

    for level in run_etl_job.LEVEL_NAMES:
        assert not (base / level).exists()
    assert (base / "_duckdb_temp").exists()
    assert (base / "operator_blob.bin").exists()
    assert base.exists()


def test_build_seed_env_passthrough(monkeypatch, base_env):
    monkeypatch.setenv("PGDATABASE", "overridden-db")
    monkeypatch.setenv("ETL_VERSION", "42")
    cfg = run_etl_job.get_config()
    env = run_etl_job.build_seed_env(cfg)
    assert env["PGDATABASE"] == "overridden-db"
    assert env["ETL_VERSION"] == "42"
    assert env["REDIS_URL"] == "redis://red-ish:6379"


def test_run_seed_argv_pins_ts_node_subprocess_call(monkeypatch):
    run_subprocess = MagicMock(name="subprocess.run")
    monkeypatch.setattr(run_etl_job.subprocess, "run", run_subprocess)
    env = {"REDIS_URL": "redis://x:6379", "PARQUET_BASE_PATH": "/mnt/parquet"}
    run_etl_job.run_seed(env)
    run_subprocess.assert_called_once_with(
        ["ts-node", "/seed/seed-redis.ts"], check=True, env=env
    )


def _seed_s3_listing(s3_client, remote_keys):
    s3_client.get_paginator.return_value.paginate.return_value = [
        {"Contents": [{"Key": k} for k in remote_keys]} if remote_keys else {}
    ]


def test_sync_parquet_deletes_stale_remote_partition(tmp_path):
    base = tmp_path / "parquet"
    (base / "national" / "contest_code=NEW").mkdir(parents=True)
    (base / "national" / "contest_code=NEW" / "data_0.parquet").write_bytes(b"PAR1")

    S3_CLIENT.reset_mock()
    fresh_key = "parquet/national/contest_code=NEW/data_0.parquet"
    stale_key = "parquet/national/contest_code=OLD/data_0.parquet"
    _seed_s3_listing(S3_CLIENT, [fresh_key, stale_key])

    count = run_etl_job.sync_parquet_to_s3(S3_CLIENT, str(base), "etl-bucket")

    assert count == 1
    assert S3_CLIENT.upload_file.call_count == 1
    assert S3_CLIENT.upload_file.call_args.args[2] == fresh_key

    S3_CLIENT.get_paginator.assert_called_once_with("list_objects_v2")
    S3_CLIENT.get_paginator.return_value.paginate.assert_called_once()
    paginate_kwargs = S3_CLIENT.get_paginator.return_value.paginate.call_args.kwargs
    assert paginate_kwargs["Bucket"] == "etl-bucket"
    assert paginate_kwargs["Prefix"] == "parquet/"

    S3_CLIENT.delete_objects.assert_called_once()
    delete_kwargs = S3_CLIENT.delete_objects.call_args.kwargs
    assert delete_kwargs["Bucket"] == "etl-bucket"
    deleted_objs = delete_kwargs["Delete"]["Objects"]
    assert [o["Key"] for o in deleted_objs] == [stale_key]
    assert delete_kwargs["Delete"]["Quiet"] is True


def test_sync_parquet_no_delete_when_remote_matches_local(tmp_path):
    base = tmp_path / "parquet"
    (base / "national" / "contest_code=1").mkdir(parents=True)
    (base / "national" / "contest_code=1" / "data_0.parquet").write_bytes(b"PAR1")

    S3_CLIENT.reset_mock()
    key = "parquet/national/contest_code=1/data_0.parquet"
    _seed_s3_listing(S3_CLIENT, [key])

    count = run_etl_job.sync_parquet_to_s3(S3_CLIENT, str(base), "etl-bucket")

    assert count == 1
    assert S3_CLIENT.upload_file.call_args.args[2] == key
    S3_CLIENT.delete_objects.assert_not_called()


def test_cloud_mode_skips_clean_and_syncs_before_seed(monkeypatch, tmp_path, base_env):
    monkeypatch.setenv("ETL_CLOUD_MODE", "1")
    monkeypatch.setenv("PARQUET_BASE_PATH", str(tmp_path / "parquet"))

    S3_CLIENT.reset_mock()
    SNS_CLIENT.reset_mock()
    AGG_MOD.aggregate_all_levels.reset_mock()
    AGG_MOD.aggregate_all_levels.side_effect = None
    run_result = MagicMock()
    run_result.levels = {lvl: _make_level_result() for lvl in run_etl_job.LEVEL_NAMES}
    AGG_MOD.aggregate_all_levels.return_value = run_result

    clean_mock = MagicMock(name="clean_parquet_base")
    monkeypatch.setattr(run_etl_job, "clean_parquet_base", clean_mock)

    events = []
    sync_mock = MagicMock(name="_aws_s3_sync")
    sync_mock.side_effect = lambda **kw: events.append(("sync", kw["label"], kw["dest"]))
    monkeypatch.setattr(run_etl_job, "_aws_s3_sync", sync_mock)

    run_seed_mock = MagicMock(name="run_seed")
    run_seed_mock.side_effect = lambda env: events.append(("seed", env))
    monkeypatch.setattr(run_etl_job, "run_seed", run_seed_mock)

    with pytest.raises(SystemExit) as exc:
        run_etl_job.main()

    assert exc.value.code == 0

    # EFS is NOT cleared up-front in cloud mode (versioned symlink swap).
    clean_mock.assert_not_called()

    assert sync_mock.call_count == 2
    labels = [c.kwargs["label"] for c in sync_mock.call_args_list]
    assert labels == ["staging->S3", "S3->EFS"]

    # S3->EFS sync targets a NEW versioned dir (never the live path).
    efs_dest = sync_mock.call_args_list[1].kwargs["dest"]
    versions_root = Path(tmp_path / "parquet" / run_etl_job.VERSIONS_DIR_NAME)
    assert efs_dest.startswith(str(versions_root / "v"))
    assert efs_dest.endswith("/")

    # The `current` symlink is flipped atomically BEFORE the seed.
    assert (Path(tmp_path / "parquet" / run_etl_job.CURRENT_LINK_NAME)).is_symlink()

    # Seed runs LAST so results:version bumps after EFS is populated.
    assert [e[0] for e in events] == ["sync", "sync", "seed"]

    seed_env = run_seed_mock.call_args.args[0]
    assert seed_env["PARQUET_BASE_PATH"] == "/tmp/parquet_staging"


def test_migrate_legacy_layout_moves_level_dirs_and_symlinks(tmp_path):
    base = tmp_path / "parquet"
    for level in run_etl_job.LEVEL_NAMES:
        (base / level / "contest_code=1").mkdir(parents=True)
        (base / level / "contest_code=1" / "data_0.parquet").write_bytes(b"PAR1")
    (base / "operator_blob.bin").write_bytes(b"x")

    run_etl_job._migrate_legacy_layout(str(base))

    current = base / run_etl_job.CURRENT_LINK_NAME
    assert current.is_symlink()
    assert (current.resolve() / "national" / "contest_code=1" / "data_0.parquet").exists()
    for level in run_etl_job.LEVEL_NAMES:
        assert not (base / level).exists(), f"legacy {level} not moved"
    assert (base / "operator_blob.bin").exists()


def test_migrate_legacy_layout_idempotent(tmp_path):
    base = tmp_path / "parquet"
    base.mkdir(parents=True)
    current = base / run_etl_job.CURRENT_LINK_NAME
    target = base / "versions" / "v9"
    target.mkdir(parents=True)
    current.symlink_to(run_etl_job.VERSIONS_DIR_NAME + "/v9")

    run_etl_job._migrate_legacy_layout(str(base))

    assert current.is_symlink()
    assert current.resolve() == target.resolve()


def test_gc_old_versions_keeps_most_recent_and_active(tmp_path):
    base = tmp_path / "parquet"
    versions = base / run_etl_job.VERSIONS_DIR_NAME
    old = versions / "v0"
    active = versions / "v1"
    newest = versions / "v2"
    for d in (old, active, newest):
        d.mkdir(parents=True)

    current = base / run_etl_job.CURRENT_LINK_NAME
    current.symlink_to(run_etl_job.VERSIONS_DIR_NAME + "/v1")

    run_etl_job._gc_old_versions(str(base), keep=2)

    assert not old.exists()
    assert active.exists()
    assert newest.exists()


def test_gc_old_versions_never_removes_active(tmp_path):
    base = tmp_path / "parquet"
    versions = base / run_etl_job.VERSIONS_DIR_NAME
    active = versions / "v1"
    active.mkdir(parents=True)
    current = base / run_etl_job.CURRENT_LINK_NAME
    current.symlink_to(run_etl_job.VERSIONS_DIR_NAME + "/v1")

    run_etl_job._gc_old_versions(str(base), keep=0)

    assert active.exists()


def test_gc_best_effort_removes_retired_versions(tmp_path):
    base = tmp_path / "parquet"
    versions = base / run_etl_job.VERSIONS_DIR_NAME
    old = versions / "v0"
    active = versions / "v1"
    newest = versions / "v2"
    for d in (old, active, newest):
        d.mkdir(parents=True)
    current = base / run_etl_job.CURRENT_LINK_NAME
    current.symlink_to(run_etl_job.VERSIONS_DIR_NAME + "/v1")

    run_etl_job._gc_old_versions_best_effort(str(base), keep=2)

    assert not old.exists()
    assert active.exists()
    assert newest.exists()


def test_gc_best_effort_returns_without_blocking_on_slow_gc(monkeypatch, tmp_path, capsys):
    blocker = threading.Event()

    def slow_gc(base, keep=2):
        blocker.wait()

    monkeypatch.setattr(run_etl_job, "_gc_old_versions", slow_gc)

    start = time.monotonic()
    run_etl_job._gc_old_versions_best_effort(str(tmp_path), keep=2, timeout=0.1)
    elapsed = time.monotonic() - start
    blocker.set()

    assert elapsed < 1.0
    assert "deferring to next run" in capsys.readouterr().out


def test_cloud_mode_seed_precedes_gc_and_exits_zero(monkeypatch, tmp_path, base_env):
    monkeypatch.setenv("ETL_CLOUD_MODE", "1")
    monkeypatch.setenv("PARQUET_BASE_PATH", str(tmp_path / "parquet"))

    S3_CLIENT.reset_mock()
    SNS_CLIENT.reset_mock()
    AGG_MOD.aggregate_all_levels.reset_mock()
    AGG_MOD.aggregate_all_levels.side_effect = None
    run_result = MagicMock()
    run_result.levels = {lvl: _make_level_result() for lvl in run_etl_job.LEVEL_NAMES}
    AGG_MOD.aggregate_all_levels.return_value = run_result

    monkeypatch.setattr(run_etl_job, "clean_parquet_base", MagicMock())
    monkeypatch.setattr(run_etl_job, "_aws_s3_sync", MagicMock())

    order = []
    monkeypatch.setattr(run_etl_job, "run_seed", lambda env: order.append("seed"))
    monkeypatch.setattr(
        run_etl_job,
        "_gc_old_versions_best_effort",
        lambda base, keep=run_etl_job.KEEP_EFS_VERSIONS, timeout=run_etl_job.GC_TIMEOUT_SECONDS: order.append("gc"),
    )

    with pytest.raises(SystemExit) as exc:
        run_etl_job.main()

    assert exc.value.code == 0
    assert order == ["seed", "gc"]


class TestGenerateContestNames:
    def test_writes_code_to_name_map(self, tmp_path):
        src = tmp_path / "contest.csv"
        src.write_text(
            'CONTEST_CODE,CONTEST_NAME\n'
            '0000000001,"President"\n'
            '0000000002,"Vice-President, Philippines"\n'
        )
        dest = tmp_path / "contest-names.json"

        run_etl_job.generate_contest_names(src, dest)

        assert json.loads(dest.read_text()) == {
            "0000000001": "President",
            "0000000002": "Vice-President, Philippines",
        }


class TestPhaseReporter:
    def test_reports_phase_and_history(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "redis", REDIS_STUB)
        REDIS_CLIENT.reset_mock()
        REDIS_CLIENT.hget.return_value = None

        reporter = run_etl_job.PhaseReporter("redis://red-ish:6379", "job-1")
        reporter.report("download", "")
        reporter.report("aggregate", "started")

        first_call = REDIS_CLIENT.hset.call_args_list[0]
        mapping = first_call.kwargs["mapping"]
        assert mapping["phase"] == "download"
        assert mapping["history"] == json.dumps(
            [{"phase": "download", "detail": "", "updatedAt": mapping["updated_at"]}]
        )
        REDIS_CLIENT.expire.assert_called_with("etl:job:job-1", 86400)

    def test_redis_failure_never_raises(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "redis", REDIS_STUB)
        REDIS_CLIENT.reset_mock()
        REDIS_CLIENT.hset.side_effect = RuntimeError("redis down")

        reporter = run_etl_job.PhaseReporter("redis://red-ish:6379", "job-2")
        reporter.report("aggregate")  # must not raise


class TestFailedParseHistory:
    def test_inserts_failed_row(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "psycopg2", PG_STUB)
        REDIS_CLIENT.reset_mock()
        PG_CONN.reset_mock()
        PG_CONN.cursor.return_value.__enter__.return_value.execute.assert_not_called()

        run_etl_job._insert_failed_parse_history(
            {"results_key": "uploads/results.csv", "etl_version": "1"},
            RuntimeError("boom"),
        )

        sql = PG_CONN.cursor.return_value.__enter__.return_value.execute.call_args.args[0]
        assert "INSERT INTO parse_history" in sql
        params = PG_CONN.cursor.return_value.__enter__.return_value.execute.call_args.args[1]
        assert params[0] == "uploads/results.csv"
        assert params[3] == "FAILED"
        assert "boom" in params[4]
        PG_CONN.commit.assert_called_once()

    def test_pg_failure_never_raises(self, monkeypatch):
        monkeypatch.setitem(sys.modules, "psycopg2", PG_STUB)
        PG_CONN.reset_mock()
        PG_CONN.cursor.side_effect = RuntimeError("pg down")

        run_etl_job._insert_failed_parse_history(
            {"results_key": "uploads/results.csv", "etl_version": "1"},
            RuntimeError("boom"),
        )