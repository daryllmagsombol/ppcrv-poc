#!/usr/bin/env python3
"""Reset the app to the zero-vote prepared state (see docs/DEV-SETUP.md §0).

Equivalent to manually running:
    redis-cli FLUSHDB
    TRUNCATE scan_records, precinct_parquet_status, parse_history
    remove apps/etl/output + apps/api/.parquet_status
    python load_ref_data.py --fresh
    node generate-contest-names.mjs
    python generate_zero_vote_results.py
    python run_aggregation.py sample-csv/results-zero.csv ...

Usage (from the repo root):
    python apps/etl/scripts/load_zero_vote_state.py                     # reset + zero-vote build
    python apps/etl/scripts/load_zero_vote_state.py --live sample-csv/barmm-50-results.csv
                                                                        # reset + aggregate real snapshot (Live state)
    python apps/etl/scripts/load_zero_vote_state.py --no-clean          # build only, skip reset steps
    python apps/etl/scripts/load_zero_vote_state.py --no-redis          # skip Redis FLUSHDB
    python apps/etl/scripts/load_zero_vote_state.py --sample 100000     # sample the results CSV for a fast dev run

Stop the dev servers first — anything running may re-create state mid-reset.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]          # apps/etl/scripts/x.py -> repo root
SCRIPTS = Path(__file__).resolve().parent
TRANSACTIONAL_TABLES = ("scan_records", "precinct_parquet_status", "parse_history")
PATHS_TO_DELETE = (
    REPO_ROOT / "apps" / "etl" / "output",
    REPO_ROOT / "apps" / "api" / ".parquet_status",
)


def flush_redis() -> bool:
    flushed = False
    try:
        if subprocess.call(["redis-cli", "FLUSHDB"], stdout=subprocess.DEVNULL) == 0:
            print("  [redis] FLUSHDB ok (redis-cli)", flush=True)
            flushed = True
    except FileNotFoundError:
        pass
    if not flushed:
        try:
            import redis  # type: ignore

            url = os.environ.get("REDIS_URL", "redis://localhost:6379")
            redis.Redis.from_url(url).flushdb()
            print(f"  [redis] FLUSHDB ok (redis-py, {url})", flush=True)
            flushed = True
        except Exception as exc:  # noqa: BLE001
            print(f"  [redis] Could not flush ({exc}); continuing only if Redis is not running", flush=True)
    return flushed


def truncate_tables(env: dict[str, str]) -> None:
    import psycopg2  # type: ignore

    conn_str = (
        f"host={env.get('PGHOST', 'localhost')} "
        f"dbname={env.get('PGDATABASE', 'pprcv_local')} "
        f"user={env.get('PGUSER') or ''} password={env.get('PGPASSWORD') or ''}"
    )
    try:
        with psycopg2.connect(conn_str) as conn:
            with conn.cursor() as cur:
                cur.execute(f"TRUNCATE {', '.join(TRANSACTIONAL_TABLES)}")
        print(f"  [pg] TRUNCATE {', '.join(TRANSACTIONAL_TABLES)} (db={env.get('PGDATABASE', '?')})", flush=True)
    except psycopg2.errors.UndefinedTable:
        # First run: the API creates these tables lazily on boot. Nothing to
        # truncate yet is already the clean state.
        print("  [pg] transactional tables not created yet (first run) - skipping TRUNCATE", flush=True)


def clean_paths() -> None:
    for p in PATHS_TO_DELETE:
        if p.exists():
            try:
                shutil.rmtree(p)
            except NotADirectoryError:
                p.unlink()
            print(f"  [fs] removed {p}", flush=True)


def pg_env_from_configs() -> dict[str, str]:
    """Read PG* keys from apps/api/.env and apps/etl/.env (etl takes precedence)."""
    env = dict(os.environ)
    for env_file in (REPO_ROOT / "apps" / "api" / ".env", REPO_ROOT / "apps" / "etl" / ".env"):
        if env_file.exists():
            for line in env_file.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, value = line.split("=", 1)
                    if key.startswith("PG") and value:
                        env[key] = value
    return env


def redis_reachable(redis_url: str) -> bool:
    import socket
    from urllib.parse import urlparse

    host = urlparse(redis_url).hostname
    port = urlparse(redis_url).port or 6379
    if not host:
        return False
    try:
        with socket.create_connection((host, port), timeout=2):
            pass
        return True
    except OSError:
        return False


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(line_buffering=True)  # noqa: F821 - list of streams
        except AttributeError:
            pass
        stream.flush()

    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--live", type=Path, metavar="RESULTS_CSV",
                        help="Aggregate this results CSV instead of the zero-vote file (reaches the Live state)")
    parser.add_argument("--sample", type=int, default=None, help="Sample N rows of the results CSV for a fast dev run")
    parser.add_argument("--no-clean", action="store_true", help="Skip reset steps (flush/truncate/delete)")
    parser.add_argument("--no-redis", action="store_true", help="Skip Redis FLUSHDB")
    parser.add_argument("--no-geo", action="store_true", help="Skip the zero-vote build and aggregation")
    parser.add_argument("--no-seed", action="store_true",
                        help="Skip auto-seeding Redis after --live aggregation (see below)")
    args = parser.parse_args()

    env = pg_env_from_configs()
    python = sys.executable

    # Step 1: clean state
    if args.no_clean:
        print("[1/4] Skipping cleanup (--no-clean)", flush=True)
    else:
        print("[1/4] Cleaning state...", flush=True)
        if not args.no_redis:
            flush_redis()
        truncate_tables(env)
        clean_paths()

    # Step 2: reference data
    print("[2/4] Reference data...", flush=True)
    subprocess.check_call([python, str(SCRIPTS / "load_ref_data.py"), "--fresh"])
    subprocess.check_call(["node", str(SCRIPTS / "generate-contest-names.mjs")])

    # Step 3: aggregate results
    if args.no_geo:
        print("[3/4] Skipping aggregation (--no-geo); keeping whatever is already in apps/etl/output", flush=True)
    elif args.live:
        print(f"[3/4] Aggregating live results: {args.live}", flush=True)
        cmd = [python, str(SCRIPTS / "run_aggregation.py"), str(args.live),
               str(REPO_ROOT / "sample-csv" / "precincts.csv"),
               str(REPO_ROOT / "apps" / "etl" / "output"),
               "--candidates", str(REPO_ROOT / "sample-csv" / "candidates.csv"), "--refresh"]
        if args.sample:
            cmd.extend(["--sample", str(args.sample)])
        subprocess.check_call(cmd)
    else:
        print("[3/4] Aggregating zero-vote results...", flush=True)
        subprocess.check_call([python, str(SCRIPTS / "generate_zero_vote_results.py")])
        subprocess.check_call([python, str(SCRIPTS / "run_aggregation.py"),
                               str(REPO_ROOT / "sample-csv" / "results-zero.csv"),
                               str(REPO_ROOT / "sample-csv" / "precincts.csv"),
                               str(REPO_ROOT / "apps" / "etl" / "output"),
                               "--candidates", str(REPO_ROOT / "sample-csv" / "candidates.csv"),
                               "--refresh"])

    # Step 4: seed Redis when needed. With REDIS_URL configured, the API serves
    # analytics from Redis; an unseeded Redis shows empty analytics even though
    # Parquet holds real votes. Seed after a --live aggregation so the cached
    # path (prod behavior) matches the DuckDB fallback. Zero-vote mode stays
    # unseeded on purpose (see DEV-SETUP.md section 0) - the DuckDB fallback
    # renders the 0% state there.
    if args.live and not args.no_geo and not args.no_seed:
        redis_url = os.environ.get("REDIS_URL", "")
        if not redis_url:
            api_env = REPO_ROOT / "apps" / "api" / ".env"
            if api_env.exists():
                for line in api_env.read_text(encoding="utf-8").splitlines():
                    if line.strip().startswith("REDIS_URL="):
                        redis_url = line.split("=", 1)[1].strip()
                        break
        if redis_url and redis_reachable(redis_url):
            print("[4/4] Seeding Redis analytics cache...", flush=True)
            seed_env = dict(os.environ)
            seed_env["REDIS_URL"] = redis_url
            subprocess.check_call(
                ["npx.cmd" if os.name == "nt" else "npx", "ts-node", str(REPO_ROOT / "apps" / "api" / "scripts" / "seed-redis.ts")],
                cwd=REPO_ROOT, env=seed_env,
            )
        else:
            print(
                f"[4/4] Redis not reachable ({redis_url or 'REDIS_URL unset'}); skipping seed. "
                "Analytics will be served by the DuckDB fallback (same data).",
                flush=True,
            )
    elif args.live:
        print("[4/4] Skipping Redis seed (--no-seed)", flush=True)

    print("\nDone. Start the app with:  pnpm dev", flush=True)


if __name__ == "__main__":
    main()
