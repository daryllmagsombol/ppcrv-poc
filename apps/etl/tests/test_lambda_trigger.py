import json
import sys
import types
from pathlib import Path
from unittest.mock import MagicMock

import pytest

REPO_ROOT = Path(__file__).resolve().parents[3]
LAMBDA_DIR = REPO_ROOT / "apps" / "etl" / "lambda"


def _install_botocore_stub():
    bce = types.ModuleType("botocore.exceptions")

    class ClientError(Exception):
        def __init__(self, error_response, operation_name="HeadObject"):
            self.response = error_response
            self.operation_name = operation_name
            super().__init__(str(error_response.get("Error", {}).get("Code", "")))

    bce.ClientError = ClientError

    bc = types.ModuleType("botocore")
    bc.exceptions = bce
    sys.modules["botocore"] = bc
    sys.modules["botocore.exceptions"] = bce
    return ClientError


CLIENT_ERROR = _install_botocore_stub()


def _install_boto3_stub():
    boto3_stub = types.ModuleType("boto3")
    s3 = MagicMock(name="s3_client")
    ecs = MagicMock(name="ecs_client")
    sns = MagicMock(name="sns_client")

    def client(name, region_name=None, **kw):
        if name == "s3":
            return s3
        if name == "ecs":
            return ecs
        if name == "sns":
            return sns
        return MagicMock(name=f"{name}_client")

    boto3_stub.client = client
    sys.modules["boto3"] = boto3_stub
    return boto3_stub, s3, ecs, sns


BOTO3_STUB, S3_CLIENT, ECS_CLIENT, SNS_CLIENT = _install_boto3_stub()


def _install_redis_stub():
    redis_stub = types.ModuleType("redis")
    redis_client = MagicMock(name="redis_client")
    redis_stub.Redis = MagicMock(name="Redis")
    redis_stub.Redis.from_url.return_value = redis_client
    sys.modules["redis"] = redis_stub
    return redis_stub, redis_client


REDIS_STUB, REDIS_CLIENT = _install_redis_stub()

if str(LAMBDA_DIR) not in sys.path:
    sys.path.insert(0, str(LAMBDA_DIR))

import index  # noqa: E402  (after stubs in sys.modules)


@pytest.fixture
def base_env(monkeypatch):
    monkeypatch.setenv("S3_BUCKET", "etl-bucket")
    monkeypatch.setenv("REDIS_URL", "redis://red-ish:6379")
    monkeypatch.setenv("ECS_CLUSTER", "ppcrv-prod-cluster")
    monkeypatch.setenv("ECS_TASK_DEFINITION_ARN", "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-etl:1")
    monkeypatch.setenv("ECS_SUBNETS", "subnet-aaa,subnet-bbb")
    monkeypatch.setenv("ECS_SG", "sg-etl")
    monkeypatch.setenv("SNS_TOPIC_ARN", "arn:aws:sns:ap-southeast-1:123:etl-failures")
    monkeypatch.setenv("ECS_REF_TASK_DEFINITION_ARN", "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-load-ref:1")


def _record(key: str) -> dict:
    return {
        "eventID": f"event-{key}",
        "eventName": "ObjectCreated:Put",
        "s3": {
            "bucket": {"name": "etl-bucket"},
            "object": {"key": key, "sequencer": f"seq-{key}"},
        },
    }


def _reset_all():
    S3_CLIENT.reset_mock(side_effect=True, return_value=True)
    ECS_CLIENT.reset_mock(side_effect=True, return_value=True)
    SNS_CLIENT.reset_mock(side_effect=True, return_value=True)
    REDIS_CLIENT.reset_mock(side_effect=True, return_value=True)
    REDIS_STUB.Redis.from_url.reset_mock(side_effect=True, return_value=True)
    REDIS_STUB.Redis.from_url.return_value = REDIS_CLIENT
    REDIS_CLIENT.set.return_value = True
    ECS_CLIENT.run_task.return_value = {
        "tasks": [{"taskArn": "arn:aws:ecs:ap-southeast-1:123:task/ppcrv-prod-cluster/manual"}],
        "failures": [],
    }


def test_handler_no_op_when_other_file_missing(base_env):
    _reset_all()
    S3_CLIENT.head_object.side_effect = [None, CLIENT_ERROR({"Error": {"Code": "404"}})]

    result = index.handler({"Records": [_record("uploads/results.csv")]}, None)

    assert result["status"] == "no-op"
    assert result["reason"] == "waiting-other-file"
    assert S3_CLIENT.head_object.call_count == 2
    REDIS_STUB.Redis.from_url.assert_not_called()
    ECS_CLIENT.run_task.assert_not_called()


def test_handler_runs_task_when_both_files_present(base_env):
    _reset_all()
    ECS_CLIENT.run_task.return_value = {
        "tasks": [{"taskArn": "arn:aws:ecs:ap-southeast-1:123:task/ppcrv-prod-cluster/abc"}],
        "failures": [],
    }
    REDIS_CLIENT.set.return_value = True

    result = index.handler({"Records": [_record("uploads/results.csv")]}, None)

    assert result["status"] == "ok"
    assert result["task_arn"] == "arn:aws:ecs:ap-southeast-1:123:task/ppcrv-prod-cluster/abc"
    assert result["job_id"]

    REDIS_STUB.Redis.from_url.assert_called_once()
    REDIS_CLIENT.set.assert_called_once()
    set_kw = REDIS_CLIENT.set.call_args.kwargs
    assert set_kw["nx"] is True
    assert set_kw["ex"] == 300

    REDIS_CLIENT.lpush.assert_called_once()
    list_key, list_value = REDIS_CLIENT.lpush.call_args.args
    assert list_key == "etl:jobs"
    assert '"results_key": "uploads/results.csv"' in list_value
    assert '"precincts_key": "uploads/precincts.csv"' in list_value

    ECS_CLIENT.run_task.assert_called_once()
    kw = ECS_CLIENT.run_task.call_args.kwargs
    assert kw["cluster"] == "ppcrv-prod-cluster"
    assert kw["taskDefinition"] == "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-etl:1"
    assert kw["launchType"] == "FARGATE"
    awsvpc = kw["networkConfiguration"]["awsvpcConfiguration"]
    assert awsvpc["subnets"] == ["subnet-aaa", "subnet-bbb"]
    assert awsvpc["securityGroups"] == ["sg-etl"]
    assert awsvpc["assignPublicIp"] == "DISABLED"
    overrides = kw["overrides"]["containerOverrides"][0]
    assert overrides["name"] == "etl"
    env = {e["name"]: e["value"] for e in overrides["environment"]}
    assert env["RESULTS_KEY"] == "uploads/results.csv"
    assert env["PRECINCTS_KEY"] == "uploads/precincts.csv"
    assert env["JOB_ID"] == result["job_id"]

    SNS_CLIENT.publish.assert_not_called()


def test_handler_skips_when_lock_held(base_env):
    _reset_all()
    REDIS_CLIENT.set.return_value = None  # lock already held

    result = index.handler({"Records": [_record("uploads/results.csv")]}, None)

    assert result["status"] == "skipped"
    assert result["reason"] == "lock-held"
    REDIS_CLIENT.set.assert_called_once()
    REDIS_CLIENT.lpush.assert_not_called()
    ECS_CLIENT.run_task.assert_not_called()
    SNS_CLIENT.publish.assert_not_called()


def test_handler_falls_back_without_lock_on_redis_failure(base_env, caplog):
    _reset_all()
    REDIS_STUB.Redis.from_url.side_effect = RuntimeError("redis down")
    ECS_CLIENT.run_task.return_value = {"tasks": [{"taskArn": "task-arn"}], "failures": []}

    with caplog.at_level("WARNING"):
        result = index.handler({"Records": [_record("uploads/results.csv")]}, None)

    assert result["status"] == "ok"
    assert any("proceeding WITHOUT lock" in rec.message for rec in caplog.records)
    REDIS_CLIENT.lpush.assert_not_called()
    ECS_CLIENT.run_task.assert_called_once()
    SNS_CLIENT.publish.assert_not_called()


def test_handler_publishes_sns_on_failure(base_env):
    _reset_all()
    REDIS_CLIENT.set.return_value = True
    ECS_CLIENT.run_task.side_effect = RuntimeError("ecs boom")

    with pytest.raises(RuntimeError, match="ecs boom"):
        index.handler({"Records": [_record("uploads/results.csv")]}, None)

    SNS_CLIENT.publish.assert_called_once()
    publish_kw = SNS_CLIENT.publish.call_args.kwargs
    assert publish_kw["TopicArn"] == "arn:aws:sns:ap-southeast-1:123:etl-failures"
    assert "ecs boom" in publish_kw["Message"]


def test_handler_publishes_sns_on_runtask_failures_field(base_env):
    _reset_all()
    REDIS_CLIENT.set.return_value = True
    ECS_CLIENT.run_task.return_value = {
        "tasks": [],
        "failures": [{"arn": "arn:...", "reason": "RESOURCE:CPU"}],
    }

    with pytest.raises(RuntimeError, match="ecs:RunTask reported failures"):
        index.handler({"Records": [_record("uploads/results.csv")]}, None)

    SNS_CLIENT.publish.assert_called_once()
    assert "ecs:RunTask reported failures" in SNS_CLIENT.publish.call_args.kwargs["Message"]


def test_handler_wrong_bucket_returns(base_env, monkeypatch):
    _reset_all()
    monkeypatch.setenv("S3_BUCKET", "different-bucket")

    result = index.handler({"Records": [_record("uploads/results.csv")]}, None)

    assert result["status"] == "no-op"
    assert result["reason"] == "wrong-bucket"
    S3_CLIENT.head_object.assert_not_called()
    REDIS_STUB.Redis.from_url.assert_not_called()
    ECS_CLIENT.run_task.assert_not_called()
    SNS_CLIENT.publish.assert_not_called()


def test_handler_filters_non_csv_events(base_env):
    _reset_all()
    result = index.handler({"Records": [_record("uploads/note.txt")]}, None)

    assert result["status"] == "no-op"
    assert result["reason"] == "no-csv-records"
    S3_CLIENT.head_object.assert_not_called()
    REDIS_STUB.Redis.from_url.assert_not_called()
    ECS_CLIENT.run_task.assert_not_called()


def test_manual_aggregate_runs_etl_task(base_env):
    _reset_all()
    S3_CLIENT.head_object.side_effect = None

    result = index.handler({"job_type": "aggregate"}, None)

    assert result["status"] == "ok"
    assert result["job_type"] == "aggregate"
    assert result["task_arn"]
    kwargs = ECS_CLIENT.run_task.call_args.kwargs
    assert kwargs["taskDefinition"] == "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-etl:1"
    env_pairs = kwargs["overrides"]["containerOverrides"][0]["environment"]
    env_map = {p["name"]: p["value"] for p in env_pairs}
    assert env_map["RESULTS_KEY"] == "uploads/results.csv"
    assert env_map["PRECINCTS_KEY"] == "uploads/precincts.csv"
    assert "JOB_ID" in env_map
    record = json.loads(REDIS_CLIENT.lpush.call_args.args[1])
    assert record["job_type"] == "aggregate"
    assert record["status"] == "RUNNING"
    assert record["task_arn"] == result["task_arn"]
    lock_key = REDIS_CLIENT.set.call_args.args[0]
    assert lock_key == "etl:trigger:lock:aggregate"


def test_manual_ref_load_runs_load_ref_task(base_env):
    _reset_all()

    result = index.handler({"job_type": "ref_load"}, None)

    assert result["status"] == "ok"
    assert result["job_type"] == "ref_load"
    kwargs = ECS_CLIENT.run_task.call_args.kwargs
    assert kwargs["taskDefinition"] == "arn:aws:ecs:ap-southeast-1:123:task-definition/ppcrv-prod-load-ref:1"
    assert kwargs["overrides"]["containerOverrides"][0]["environment"] == []
    lock_key = REDIS_CLIENT.set.call_args.args[0]
    assert lock_key == "etl:trigger:lock:ref_load"


def test_manual_skips_when_lock_held(base_env):
    _reset_all()
    REDIS_CLIENT.set.return_value = False

    result = index.handler({"job_type": "aggregate"}, None)

    assert result["status"] == "skipped"
    assert result["reason"] == "lock-held"
    ECS_CLIENT.run_task.assert_not_called()


def test_manual_invalid_job_type_no_op(base_env):
    _reset_all()

    result = index.handler({"job_type": "bogus"}, None)

    assert result["status"] == "no-op"
    ECS_CLIENT.run_task.assert_not_called()


def test_manual_publishes_sns_on_runtask_failure(base_env):
    _reset_all()
    ECS_CLIENT.run_task.side_effect = RuntimeError("capacity")

    with pytest.raises(RuntimeError):
        index.handler({"job_type": "ref_load"}, None)

    SNS_CLIENT.publish.assert_called_once()