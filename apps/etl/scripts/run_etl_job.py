#!/usr/bin/env python3
"""Cloud orchestrator entrypoint for the ETL pipeline.

Reads its entire configuration from environment variables (no CLI args) so ECS
can run it via a command override. Drives: S3 download -> aggregate -> S3 sync
-> seed-redis subprocess. Idempotent / re-runnable (clean-slate parquet base).
"""

from __future__ import annotations

import csv
import itertools
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
import boto3

LEVEL_NAMES = (
    "national",
    "region",
    "province",
    "municipality",
    "barangay",
    "precinct",
)

VERSIONS_DIR_NAME = "versions"
CURRENT_LINK_NAME = "current"
KEEP_EFS_VERSIONS = 2
GC_TIMEOUT_SECONDS = 60.0

DEFAULT_REGION = "ap-southeast-1"
DEFAULT_CONTEST_CSV_KEY = "ref/contest.csv"
DEFAULT_CANDIDATES_KEY = "ref/candidates.csv"
DEFAULT_PARQUET_BASE_PATH = "/mnt/parquet"


def _log(message: str) -> None:
    print(message, flush=True)


def get_config() -> dict:
    required = ("S3_BUCKET", "RESULTS_KEY", "PRECINCTS_KEY", "REDIS_URL")
    missing = [name for name in required if not os.environ.get(name)]
    if missing:
        _log(f"FATAL: missing required env: {', '.join(missing)}")
        sys.exit(2)
    return {
        "s3_bucket": os.environ["S3_BUCKET"],
        "results_key": os.environ["RESULTS_KEY"],
        "precincts_key": os.environ["PRECINCTS_KEY"],
        "contest_csv_key": os.environ.get("CONTEST_CSV_KEY", DEFAULT_CONTEST_CSV_KEY),
        "candidates_key": os.environ.get("CANDIDATES_KEY", DEFAULT_CANDIDATES_KEY),
        "parquet_base_path": os.environ.get("PARQUET_BASE_PATH", DEFAULT_PARQUET_BASE_PATH),
        "redis_url": os.environ["REDIS_URL"],
        "etl_version": os.environ.get("ETL_VERSION", "1"),
        "sns_topic_arn": os.environ.get("SNS_TOPIC_ARN", ""),
        "job_id": os.environ.get("JOB_ID") or str(uuid.uuid4()),
        # Validation/perf knob: ETL_SAMPLE=N rows ( aggregator's USING SAMPLE N
        # ROWS). Empty/unset/0 = full dataset. Lets operators smoke-test the
        # pipeline on a small slice before committing to the full 24M-row run
        # (which spills DuckDB temp to EFS — slow without an SSD-backed scratch).
        "sample": int(os.environ["ETL_SAMPLE"]) if os.environ.get("ETL_SAMPLE", "").strip() else None,
    }


def download_inputs(s3_client, bucket: str, results_key: str, precincts_key: str, contest_csv_key: str, candidates_key: str) -> None:
    targets = (
        (results_key, "/tmp/results.csv"),
        (precincts_key, "/tmp/precincts.csv"),
        (contest_csv_key, "/tmp/contest.csv"),
        (candidates_key, "/tmp/candidates.csv"),
    )
    for key, dest in targets:
        _log(f"Downloading s3://{bucket}/{key} -> {dest}")
        s3_client.download_file(bucket, key, dest)


def generate_contest_names(src_csv: Path, dest_json: Path) -> int:
    """Regenerate contest-names.json from ref/contest.csv (same CONTEST_CODE →
    CONTEST_NAME map as scripts/generate-contest-names.mjs) so the dashboard's
    contest.csv upload is the single source of truth — no separate
    contest-names.json upload step."""
    names: dict[str, str] = {}
    with open(src_csv, newline="") as f:
        for row in csv.DictReader(f):
            code = (row.get("CONTEST_CODE") or "").strip()
            name = (row.get("CONTEST_NAME") or "").strip()
            if code and name:
                names[code] = name
    dest_json.write_text(json.dumps(names, indent=2))
    _log(f"Generated {len(names)} contest names -> {dest_json}")
    return len(names)


class PhaseReporter:
    """Best-effort phase progress reporter. Writes the Redis hash
    etl:job:<JOB_ID> (phase, detail, updated_at, history JSON array) — read by
    the API's GET /api/etl/status for the dashboard phase stepper. Redis
    failures are logged and swallowed: progress reporting must never break the
    pipeline."""

    def __init__(self, redis_url: str, job_id: str) -> None:
        import redis

        self._job_key = f"etl:job:{job_id}"
        self._redis = redis.Redis.from_url(redis_url, decode_responses=True)

    def report(self, phase: str, detail: str = "") -> None:
        try:
            updated_at = int(time.time())
            raw_history = self._redis.hget(self._job_key, "history")
            history = json.loads(raw_history) if raw_history else []
            history.append({"phase": phase, "detail": detail, "updatedAt": updated_at})
            self._redis.hset(
                self._job_key,
                mapping={
                    "phase": phase,
                    "detail": detail,
                    "updated_at": updated_at,
                    "history": json.dumps(history),
                },
            )
            self._redis.expire(self._job_key, 86400)
        except Exception as exc:
            _log(f"WARNING: phase report failed ({phase}): {exc!r}")


_REPORTER: PhaseReporter | None = None


def _report_phase(phase: str, detail: str = "") -> None:
    if _REPORTER is not None:
        _REPORTER.report(phase, detail)


def _insert_failed_parse_history(cfg: dict, exc: BaseException) -> None:
    """Best-effort FAILED row in parse_history so the dashboard history shows
    failed runs (previously failures only reached SNS)."""
    try:
        import psycopg2

        conn = psycopg2.connect("")  # uses PG* env vars incl. PGPASSWORD
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO parse_history (filename, sha256_hash, csv_row_count, status, error_message, etl_version) "
                "VALUES (%s, %s, %s, %s, %s, %s)",
                (
                    cfg["results_key"],
                    "-",
                    None,
                    "FAILED",
                    repr(exc)[:5000],
                    int(cfg["etl_version"]) if str(cfg.get("etl_version", "")).strip().isdigit() else None,
                ),
            )
        conn.commit()
        conn.close()
        _log("Recorded FAILED row in parse_history")
    except Exception as pg_exc:
        _log(f"WARNING: could not record FAILED parse_history row: {pg_exc!r}")


def clean_parquet_base(base: str) -> None:
    _log(f"Clean-slate {base} (clearing {len(LEVEL_NAMES)} level dirs)")
    base_path = Path(base)
    for level in LEVEL_NAMES:
        level_dir = base_path / level
        if level_dir.exists():
            shutil.rmtree(level_dir)
    os.makedirs(base, exist_ok=True)


def _collect_parquet_files_live(root: Path) -> list[str]:
    """Return sorted list of Parquet files under *root* (recursive glob). Mirrors
    aggregator's _collect_parquet_files so the success summary reports the final
    EFS paths (not the /tmp staging paths) when ETL_CLOUD_MODE=1."""
    return sorted(str(p) for p in root.rglob("*.parquet"))


def sync_parquet_to_s3(s3_client, base: str, bucket: str) -> int:
    prefix = "parquet/"
    base_path = Path(base)
    put_keys: set[str] = set()
    count = 0
    for level in LEVEL_NAMES:
        level_dir = base_path / level
        if not level_dir.exists():
            continue
        for local_file in level_dir.rglob("*"):
            if not local_file.is_file():
                continue
            relative = local_file.relative_to(base_path)
            key = f"parquet/{relative.as_posix()}"
            _log(f"  upload_file s3://{bucket}/{key}")
            s3_client.upload_file(str(local_file), bucket, key)
            put_keys.add(key)
            count += 1
    _log(f"Synced {count} parquet objects to s3://{bucket}/parquet/")

    remote_keys: set[str] = set()
    paginator = s3_client.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
        for obj in page.get("Contents", []) or []:
            remote_keys.add(obj["Key"])
    stale = remote_keys - put_keys
    if stale:
        sorted_stale = sorted(stale)
        for batch in itertools.batched(sorted_stale, 1000):
            s3_client.delete_objects(
                Bucket=bucket,
                Delete={"Objects": [{"Key": k} for k in batch], "Quiet": True},
            )
        _log(f"Deleted {len(stale)} stale objects under s3://{bucket}/parquet/")
    return count


def build_seed_env(cfg: dict) -> dict:
    passthrough_pg = (
        "PGHOST",
        "PGDATABASE",
        "PGUSER",
        "PGPASSWORD",
    )
    env: dict = dict(os.environ)
    env["PARQUET_BASE_PATH"] = cfg["parquet_base_path"]
    env["CSV_PATH"] = "/tmp/results.csv"
    env["CONTEST_NAMES_PATH"] = "/tmp/contest-names.json"
    env["REDIS_URL"] = cfg["redis_url"]
    env["ETL_VERSION"] = cfg["etl_version"]
    for name in passthrough_pg:
        value = os.environ.get(name)
        if value is not None:
            env[name] = value
    return env


def run_seed(env: dict) -> None:
    _log("Running bundled seed-redis via ts-node ...")
    subprocess.run(["ts-node", "/seed/seed-redis.ts"], check=True, env=env)


def _aws_s3_sync(source: str, dest: str, region: str, label: str) -> int:
    """Run `aws s3 sync` via subprocess (multi-threaded C++ upload/download —
    ~10x faster than boto3's per-file upload_file for file-heavy Hive-partitioned
    Parquet). Counts files via a post-sync `aws s3 ls --recursive --summarize` for
    the success log. Excludes the DuckDB _duckdb_temp spill dir (lives under
    staging_dir) — it's per-task ephemeral and never wanted in S3.

    The Dockerfile pip-installs `awscli` alongside boto3; the ETL task role's
    IAM grants cover the bucket + KMS, and the AWS CLI picks up credentials
    from the task environment (env vars set by ECS for the task role)."""
    start = time.monotonic()
    cmd = [
        "aws", "s3", "sync",
        source, dest,
        "--region", region,
        "--delete",
        "--quiet",
        "--exclude", "_duckdb_temp/*",
    ]
    _log(f"[{label}] aws s3 sync {source} -> {dest}")
    result = subprocess.run(cmd, check=False, capture_output=True, text=True)
    if result.returncode != 0:
        _log(f"[{label}] aws s3 sync FAILED (exit {result.returncode}): {result.stderr[:1500]}")
        raise RuntimeError(f"aws s3 sync ({label}) exit {result.returncode}: {result.stderr[:500]}")
    elapsed = time.monotonic() - start
    # Count sync'd objects for the success log (best-effort via ls).
    is_src_s3 = source.startswith("s3://")
    list_target = source if is_src_s3 else dest  # always count S3 side
    if list_target.startswith("s3://"):
        ls = subprocess.run(
            ["aws", "s3", "ls", list_target, "--recursive", "--summarize", "--region", region],
            check=False, capture_output=True, text=True,
        )
        for line in ls.stdout.splitlines():
            if "Total Objects:" in line:
                count = int(line.split(":")[-1].strip())
                _log(f"[{label}] complete: {count} objects in {elapsed:.2f}s")
                return count
    _log(f"[{label}] complete in {elapsed:.2f}s (count unavailable)")
    return 0


def _atomic_activate_version(base: str, new_version_dir: str) -> None:
    """Atomically repoint the `current` symlink at *new_version_dir*.

    POSIX rename(2) over an existing symlink is atomic, so readers resolving
    `current` switch from the old dataset to the new one without ever observing
    a partially-synced tree."""
    base_path = Path(base)
    target = Path(new_version_dir).name
    link = base_path / CURRENT_LINK_NAME
    tmp = base_path / f".{CURRENT_LINK_NAME}.tmp"
    if tmp.is_symlink() or tmp.exists():
        tmp.unlink()
    os.symlink(f"{VERSIONS_DIR_NAME}/{target}", str(tmp))
    os.replace(str(tmp), str(link))


def _migrate_legacy_layout(base: str) -> None:
    """One-time migration to the versioned + symlink EFS layout.

    Moves the legacy top-level level dirs (national/, region/, ...) into
    versions/v0/ and points `current` at it, so the API can switch to reading
    via <base>/current without a data outage. No-op once `current` exists."""
    base_path = Path(base)
    current = base_path / CURRENT_LINK_NAME
    if current.is_symlink() or current.exists():
        return
    legacy = [base_path / lvl for lvl in LEVEL_NAMES if (base_path / lvl).is_dir()]
    if not legacy:
        return
    v0 = base_path / VERSIONS_DIR_NAME / "v0"
    v0.mkdir(parents=True, exist_ok=True)
    for level_dir in legacy:
        os.replace(str(level_dir), str(v0 / level_dir.name))
    _atomic_activate_version(base, str(v0))


def _prepare_efs_version_dir(base: str) -> str:
    """Ensure the versioned layout exists and return a fresh version dir path."""
    _migrate_legacy_layout(base)
    base_path = Path(base)
    versions_dir = base_path / VERSIONS_DIR_NAME
    versions_dir.mkdir(parents=True, exist_ok=True)
    name = f"v{int(time.time())}"
    new_dir = versions_dir / name
    if new_dir.exists():
        name = f"{name}-{uuid.uuid4().hex[:8]}"
        new_dir = versions_dir / name
    new_dir.mkdir(parents=True, exist_ok=True)
    return str(new_dir)


def _gc_old_versions(base: str, keep: int = KEEP_EFS_VERSIONS) -> None:
    """Remove retired version dirs, keeping the *keep* most recent (and never
    the active one) so operators retain a rollback target."""
    base_path = Path(base)
    versions_dir = base_path / VERSIONS_DIR_NAME
    if not versions_dir.is_dir():
        return
    current = base_path / CURRENT_LINK_NAME
    active = str(current.resolve()) if current.is_symlink() else None
    entries = sorted(
        [p for p in versions_dir.iterdir() if p.is_dir()],
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for p in entries[keep:]:
        if active is not None and str(p.resolve()) == active:
            continue
        shutil.rmtree(p, ignore_errors=True)
        _log(f"GC removed retired EFS version {p.name}")


def _gc_old_versions_best_effort(
    base: str, keep: int = KEEP_EFS_VERSIONS, timeout: float = GC_TIMEOUT_SECONDS
) -> None:
    """Run version GC in a daemon thread bounded by *timeout*.

    Deleting a large legacy version dir (tens of thousands of Parquet files)
    is one NFS metadata round-trip per file, so it can take far longer than
    the ETL itself. GC is cleanup, not correctness — it must never block the
    seed (results:version bump) or the SUCCESS marker. On timeout the daemon
    thread is abandoned and the retired dirs are retried on the next run.
    """
    t = threading.Thread(
        target=_gc_old_versions, args=(base, keep), name="efs-gc", daemon=True
    )
    t.start()
    t.join(timeout)
    if t.is_alive():
        _log(f"WARNING: EFS GC exceeded {timeout:.0f}s — deferring to next run")


def publish_failure(sns_client, topic_arn: str, job_id: str, exc: BaseException) -> None:
    if not topic_arn:
        return
    message = f"ETL job {job_id} failed: {exc!r}"
    try:
        sns_client.publish(TopicArn=topic_arn, Message=message, Subject="ETL job failure")
        _log(f"Published failure to SNS {topic_arn}")
    except Exception as publish_exc:
        _log(f"Best-effort SNS publish FAILED: {publish_exc!r}")


def main() -> None:
    cfg = get_config()
    region = os.environ.get("AWS_DEFAULT_REGION", DEFAULT_REGION)
    s3 = boto3.client("s3", region_name=region)
    sns = boto3.client("sns", region_name=region) if cfg["sns_topic_arn"] else None
    try:
        global _REPORTER
        _REPORTER = PhaseReporter(cfg["redis_url"], cfg["job_id"])
        _report_phase("download")
        download_inputs(
            s3,
            cfg["s3_bucket"],
            cfg["results_key"],
            cfg["precincts_key"],
            cfg["contest_csv_key"],
            cfg["candidates_key"],
        )
        generate_contest_names(Path("/tmp/contest.csv"), Path("/tmp/contest-names.json"))

        # ETL_CLOUD_MODE=1 (set in the in-cloud ETL task def) routes Parquet
        # writes to Fargate's ephemeral SSD (/tmp/parquet_staging/) during
        # aggregation, then `aws s3 sync` (multi-threaded C++) pushes the
        # staged tree to S3. The intermediate `shutil.copytree` to EFS is
        # SKIPPED — its NFS metadata overhead dominated the wall-time.
        #
        # In cloud mode EFS is NOT cleared up-front: the API's read mount
        # keeps serving the prior dataset until the Phase-2 backsync
        # (aws s3 sync --delete) swaps it, and seed-redis bumps results:version
        # LAST (Phase 3) so the API's version-keyed results cache invalidates
        # only after EFS is fully populated. This removes the empty-EFS window
        # that 400'd the API between the version bump and the backsync.
        #
        # Default (unset / local dev) keeps the direct-write path identical
        # to apps/etl/scripts/run_aggregation.py so USE.md's local benchmark
        # + the developer workflow are unchanged.
        cloud_mode = os.environ.get("ETL_CLOUD_MODE", "") == "1"
        staging_dir = "/tmp/parquet_staging" if cloud_mode else cfg["parquet_base_path"]
        if cloud_mode:
            # Wipe the staging dir (per-task ephemeral — survives the container
            # for debugging, but we want a clean slate each run).
            shutil.rmtree(staging_dir, ignore_errors=True)
            os.makedirs(staging_dir, exist_ok=True)
            _log(f"Cloud mode: aggregating to staging dir {staging_dir} (ephemeral SSD)")
        else:
            clean_parquet_base(cfg["parquet_base_path"])

        from etl.aggregator import aggregate_all_levels

        _report_phase("aggregate")
        result = aggregate_all_levels(
            csv_path=Path("/tmp/results.csv"),
            precincts_path=Path("/tmp/precincts.csv"),
            output_dir=Path(staging_dir),
            sample=cfg["sample"],
            candidates_path=Path("/tmp/candidates.csv"),
        )

        if cloud_mode:
            # Phase 1: S3 sync from staging SSD directly to s3://.../parquet/
            # (multi-threaded via awscli; bypasses the slow boto3 per-file
            # upload_file loop. Files keep the level/contest_code/data_X.parquet
            # Hive layout, so Glue/Athena + the API's read_parquet glob see the
            # same shape as today).
            _report_phase("sync_s3")
            s3_count = _aws_s3_sync(
                source=f"{staging_dir}/",
                dest=f"s3://{cfg['s3_bucket']}/parquet/",
                region=region,
                label="staging->S3",
            )
            _report_phase("publish_efs")
            # Phase 2: populate the API's read mount (EFS) by syncing from S3
            # into a NEW versioned dir (never the live path), then atomically
            # flip the `current` symlink. `aws s3 sync` mutates files one-by-one,
            # so syncing into a fresh versions/vN dir keeps the API reading the
            # old dataset through `current` until the atomic swap — no partial
            # reads, and the seed (results:version bump) still runs LAST.
            new_version_dir = _prepare_efs_version_dir(cfg["parquet_base_path"])
            _aws_s3_sync(
                source=f"s3://{cfg['s3_bucket']}/parquet/",
                dest=f"{new_version_dir}/",
                region=region,
                label="S3->EFS",
            )
            _atomic_activate_version(cfg["parquet_base_path"], new_version_dir)
            # Phase 3: seed-redis LAST (reads the staging SSD, so it stays fast;
            # bumps results:version only after EFS is populated — atomic switch).
            # GC of retired versions runs AFTER the seed + success marker (see
            # below) so a slow EFS delete can never block the version bump.
            _report_phase("seed_redis")
            seed_env = build_seed_env(cfg)
            seed_env["PARQUET_BASE_PATH"] = staging_dir
            run_seed(seed_env)
            # Refresh result.output_files to the final EFS paths for the success log.
            for level_name in LEVEL_NAMES:
                level = result.levels.get(level_name)
                if level:
                    level_dir = Path(new_version_dir) / level_name
                    level.output_files = _collect_parquet_files_live(level_dir)
        else:
            _report_phase("sync_s3")
            s3_count = sync_parquet_to_s3(s3, cfg["parquet_base_path"], cfg["s3_bucket"])
            _report_phase("seed_redis")
            run_seed(build_seed_env(cfg))

        _report_phase("done")
        _log("=== ETL job SUCCESS ===")
        _log(f"  job_id={cfg['job_id']}")
        for level_name in LEVEL_NAMES:
            level = result.levels.get(level_name)
            if level:
                _log(
                    f"  {level_name:>12s}: "
                    f"{int(round(level.total_votes)):>10,d} votes, "
                    f"{level.row_count:>8,d} rows, "
                    f"{len(level.output_files):>3d} files"
                )
        _log(f"  s3_objects_synced={s3_count}")

        # Best-effort GC AFTER the success marker + seed. Retired version dirs
        # are cleaned in the background; a slow/hung EFS rmtree is deferred to
        # the next run rather than blocking deploy completion.
        if cloud_mode:
            _gc_old_versions_best_effort(cfg["parquet_base_path"])

        sys.exit(0)
    except SystemExit:
        raise
    except BaseException as exc:
        _log(f"FATAL: {exc!r}")
        _report_phase("failed", repr(exc)[:500])
        _insert_failed_parse_history(cfg, exc)
        if sns is not None:
            publish_failure(sns, cfg["sns_topic_arn"], cfg["job_id"], exc)
        sys.exit(1)


if __name__ == "__main__":
    main()