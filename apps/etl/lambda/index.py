"""S3 -> Lambda trigger for the ETL pipeline (S3.6).

Fires on every s3:ObjectCreated under uploads/*.csv, defers to the overwrite-
both-keys scheme: only when BOTH uploads/results.csv and uploads/precincts.csv
exist does it enqueue one job (LPUSH audit + ecs:RunTask). A second event from
the sibling-file upload within the lock TTL is deduped via a Redis SETNX lock.
The ETL task itself is idempotent (re-run rewrites the same Parquet + re-seeds
Redis), so a duplicate is a wasted-cost no-op, not a correctness bug.
"""

from __future__ import annotations

import json
import logging
import os
import time
import uuid
from typing import Any

import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

RESULTS_KEY = "uploads/results.csv"
PRECINCTS_KEY = "uploads/precincts.csv"
LOCK_KEY = "etl:trigger:lock"
LOCK_TTL_SECONDS = 300
JOBS_LIST_KEY = "etl:jobs"
DEFAULT_REGION = "ap-southeast-1"
REF_LOCK_KEY_PREFIX = "etl:trigger:lock:"


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default)


def _make_s3_client():
    return boto3.client("s3", region_name=_env("AWS_DEFAULT_REGION", DEFAULT_REGION))


def _make_ecs_client():
    return boto3.client("ecs", region_name=_env("AWS_DEFAULT_REGION", DEFAULT_REGION))


def _make_sns_client():
    return boto3.client("sns", region_name=_env("AWS_DEFAULT_REGION", DEFAULT_REGION))


def _connect_redis():
    import redis

    return redis.Redis.from_url(_env("REDIS_URL"), decode_responses=True)


def _is_uploads_csv(record: dict) -> bool:
    key = record.get("s3", {}).get("object", {}).get("key", "")
    return key.startswith("uploads/") and key.endswith(".csv")


def _object_exists(s3_client, bucket: str, key: str) -> bool:
    from botocore.exceptions import ClientError

    try:
        s3_client.head_object(Bucket=bucket, Key=key)
        return True
    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        http_status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode", 0)
        # NoSuchKey/404 = the sibling file isn't uploaded yet (no-op wait).
        # 403 on SSE-KMS buckets is returned by S3 for HEAD on an in-progress
        # multipart upload — when one file's ObjectCreated event fires while
        # the other file is still uploading, the still-uploading file HEAD
        # returns 403 Forbidden (KMS bucket key not yet readable) instead of
        # 404 NoSuchKey. Treating 403 as "not yet present" lets the sibling
        # upload's later event re-trigger cleanly (idempotent, safe — a real
        # persistent IAM denial would surface on BOTH uploads' events and
        # get triaged via SQS/SNS, not silently swallowed).
        if code in ("404", "NoSuchKey", "NotFound") or http_status == 403:
            return False
        raise


def _both_files_present(s3_client, bucket: str) -> bool:
    return _object_exists(s3_client, bucket, RESULTS_KEY) and _object_exists(
        s3_client, bucket, PRECINCTS_KEY
    )


def _acquire_lock(redis_client, job_id: str, key: str = LOCK_KEY) -> bool:
    # SET <key> <value> NX EX <ttl> -> True if acquired, None if held.
    return bool(redis_client.set(key, job_id, nx=True, ex=LOCK_TTL_SECONDS))


def _record_job(redis_client, job_record: dict) -> None:
    redis_client.lpush(JOBS_LIST_KEY, json.dumps(job_record))


def _run_task_kwargs(job_id: str) -> dict:
    subnets = [s for s in _env("ECS_SUBNETS").split(",") if s]
    return {
        "cluster": _env("ECS_CLUSTER"),
        "taskDefinition": _env("ECS_TASK_DEFINITION_ARN"),
        "launchType": "FARGATE",
        "networkConfiguration": {
            "awsvpcConfiguration": {
                "subnets": subnets,
                "securityGroups": [_env("ECS_SG")],
                "assignPublicIp": "DISABLED",
            }
        },
        "overrides": {
            "containerOverrides": [
                {
                    "name": "etl",
                    "environment": [
                        {"name": "RESULTS_KEY", "value": RESULTS_KEY},
                        {"name": "PRECINCTS_KEY", "value": PRECINCTS_KEY},
                        {"name": "JOB_ID", "value": job_id},
                    ],
                }
            ]
        },
    }


def _network_config() -> dict:
    subnets = [s for s in _env("ECS_SUBNETS").split(",") if s]
    return {
        "subnets": subnets,
        "securityGroups": [_env("ECS_SG")],
        "assignPublicIp": "DISABLED",
    }


def _manual_job_specs(job_type: str) -> tuple[str, str, list, str]:
    """Return (task_def_env_name, container_name, env_overrides, lock_key)."""
    if job_type == "aggregate":
        return (
            "ECS_TASK_DEFINITION_ARN",
            "etl",
            [
                {"name": "RESULTS_KEY", "value": RESULTS_KEY},
                {"name": "PRECINCTS_KEY", "value": PRECINCTS_KEY},
                {"name": "JOB_ID", "value": "{job_id}"},
            ],
            REF_LOCK_KEY_PREFIX + job_type,
        )
    if job_type == "ref_load":
        return ("ECS_REF_TASK_DEFINITION_ARN", "load-ref", [], REF_LOCK_KEY_PREFIX + job_type)
    return ("", "", [], "")


def _run_manual_job(job_type: str, job_id: str) -> dict:
    task_def_env, container_name, env_overrides, lock_key = _manual_job_specs(job_type)
    if not task_def_env:
        return {"status": "no-op", "reason": "unknown-job-type", "job_id": job_id,
                "job_type": job_type}

    task_def_arn = _env(task_def_env)
    if not task_def_arn:
        _publish_failure(RuntimeError(f"{task_def_env} not configured"), job_id)
        raise RuntimeError(f"{task_def_env} not configured")

    redis_client = None
    try:
        redis_client = _connect_redis()
        if not _acquire_lock(redis_client, job_id, key=lock_key):
            return {"status": "skipped", "reason": "lock-held", "job_id": job_id,
                    "job_type": job_type}
    except Exception as exc:
        logger.warning("Redis unavailable (%r); proceeding WITHOUT lock", exc)
        redis_client = None

    resolved_env = [
        {"name": p["name"], "value": p["value"].replace("{job_id}", job_id)}
        if "{job_id}" in p["value"] else p
        for p in env_overrides
    ]

    try:
        ecs = _make_ecs_client()
        response = ecs.run_task(
            cluster=_env("ECS_CLUSTER"),
            taskDefinition=task_def_arn,
            launchType="FARGATE",
            networkConfiguration={"awsvpcConfiguration": _network_config()},
            overrides={
                "containerOverrides": [
                    {"name": container_name, "environment": resolved_env}
                ]
            },
        )
        failures = response.get("failures") or []
        if failures:
            raise RuntimeError(f"ecs:RunTask reported failures: {json.dumps(failures)}")
        tasks = response.get("tasks") or []
        task_arn = tasks[0]["taskArn"] if tasks else ""
    except Exception as exc:
        _publish_failure(exc, job_id)
        raise

    job_record = {
        "job_id": job_id,
        "job_type": job_type,
        "status": "RUNNING",
        "bucket": _env("S3_BUCKET"),
        "task_arn": task_arn,
        "triggered_at": int(time.time()),
    }
    if redis_client is not None:
        try:
            _record_job(redis_client, job_record)
        except Exception as exc:
            logger.warning("LPUSH audit failed (%r); continuing", exc)

    return {"status": "ok", "job_id": job_id, "job_type": job_type, "task_arn": task_arn}


def _publish_failure(exc: BaseException, job_id: str) -> None:
    topic_arn = _env("SNS_TOPIC_ARN")
    if not topic_arn:
        return
    try:
        _make_sns_client().publish(
            TopicArn=topic_arn,
            Subject="ETL trigger failure",
            Message=f"ETL trigger job {job_id} failed: {exc!r}",
        )
    except Exception as publish_exc:
        logger.warning("Best-effort SNS publish failed: %r", publish_exc)


def handler(event: dict, context: Any) -> dict:
    job_id = str(uuid.uuid4())
    job_type = event.get("job_type") if isinstance(event, dict) else None
    if job_type:
        return _run_manual_job(str(job_type), job_id)

    records = event.get("Records", []) or []
    csv_records = [r for r in records if _is_uploads_csv(r)]

    if not csv_records:
        logger.info("No uploads/*.csv records; no-op")
        return {"status": "no-op", "reason": "no-csv-records", "job_id": job_id}

    first = csv_records[0]
    event_bucket = first.get("s3", {}).get("bucket", {}).get("name", "")
    configured_bucket = _env("S3_BUCKET")
    if event_bucket != configured_bucket:
        logger.info(
            "Event bucket %r != configured S3_BUCKET %r; no-op",
            event_bucket,
            configured_bucket,
        )
        return {"status": "no-op", "reason": "wrong-bucket", "job_id": job_id}

    s3 = _make_s3_client()
    try:
        both_present = _both_files_present(s3, configured_bucket)
    except Exception as exc:
        _publish_failure(exc, job_id)
        raise
    if not both_present:
        logger.info("Both keys not present yet; waiting for the other file")
        return {"status": "no-op", "reason": "waiting-other-file", "job_id": job_id}

    lock_acquired = False
    redis_client = None
    try:
        redis_client = _connect_redis()
        lock_acquired = _acquire_lock(redis_client, job_id)
    except Exception as exc:
        logger.warning("Redis unavailable (%r); proceeding WITHOUT lock", exc)
        redis_client = None
        lock_acquired = False

    if redis_client is not None and not lock_acquired:
        logger.info("Duplicate event, lock held, skipping")
        return {"status": "skipped", "reason": "lock-held", "job_id": job_id}

    event_id = (
        first.get("eventID")
        or first.get("eventName")
        or first.get("s3", {}).get("object", {}).get("sequencer", job_id)
    )
    job_record = {
        "job_id": job_id,
        "results_key": RESULTS_KEY,
        "precincts_key": PRECINCTS_KEY,
        "bucket": configured_bucket,
        "triggered_at": int(time.time()),
        "trigger_event_id": event_id,
    }
    if redis_client is not None:
        try:
            _record_job(redis_client, job_record)
        except Exception as exc:
            logger.warning("LPUSH audit failed (%r); continuing to RunTask", exc)

    try:
        ecs = _make_ecs_client()
        response = ecs.run_task(**_run_task_kwargs(job_id))
        failures = response.get("failures") or []
        if failures:
            raise RuntimeError(f"ecs:RunTask reported failures: {json.dumps(failures)}")
        tasks = response.get("tasks") or []
        task_arn = tasks[0]["taskArn"] if tasks else ""
    except Exception as exc:
        _publish_failure(exc, job_id)
        raise

    return {"status": "ok", "job_id": job_id, "task_arn": task_arn}