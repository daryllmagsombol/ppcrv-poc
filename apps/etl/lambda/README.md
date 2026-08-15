# ETL S3-trigger Lambda

S3 → Lambda trigger for the ETL pipeline (Slice 3, task S3.6). Invoked by the
ETL bucket notification on `s3:ObjectCreated:*` under `uploads/*.csv`. Filters
to `results.csv` + `precincts.csv`, waits until BOTH keys exist, dedups a sibling
event via a Redis SETNX lock (300s TTL), LPUSHes an audit record to
`etl:jobs`, then `ecs:RunTask` the ETL Fargate task with per-run
`containerOverrides.environment` (`RESULTS_KEY`, `PRECINCTS_KEY`, `JOB_ID`).
Failures best-effort publish to the SNS failure topic.

## Runtime

Python 3.12. `boto3` ships with the Lambda runtime. `redis` does not — see
packaging below.

## Vendoring `redis` (operator step, run before `terraform apply`)

The Terraform `data.archive_file` zips this whole directory (`apps/etl/lambda/`),
including the `vendor/` subdir populated here. The Lambda function sets
`PYTHONPATH=/var/task/vendor` so the bundled `redis` import resolves. Populate
`vendor/` once (re-run after bumping the pin in `requirements.txt`):

```bash
pip install --target apps/etl/lambda/vendor/ -r apps/etl/lambda/requirements.txt
```

`terraform validate` / `terraform plan` do NOT require `vendor/` to be
populated (the `archive_file` data source only executes at `apply`), so CI can
run validate without the pip step. `vendor/` is the only build artifact the
operator must produce before `terraform apply` for this module.

## Tests

Unit tests are in `apps/etl/tests/test_lambda_trigger.py` and stub `boto3`,
`redis`, and `botocore.exceptions` via `sys.modules` — no `redis` install, no
AWS, no Redis required to run pytest.