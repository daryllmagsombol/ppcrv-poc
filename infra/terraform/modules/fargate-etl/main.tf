locals {
  name_prefix = "${var.project}-${var.environment}"
}

# ------------------------------------------------------------------
# CloudWatch log group
# ------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "etl" {
  name              = "/ecs/${local.name_prefix}-etl"
  retention_in_days = 14

  tags = merge(var.tags, {
    Name = "/ecs/${local.name_prefix}-etl"
  })
}

# ------------------------------------------------------------------
# IAM — execution role (pulls image + reads SSM secret + decrypts CMK)
# ------------------------------------------------------------------

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "etl_exec" {
  name               = "${local.name_prefix}-etl-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json

  tags = var.tags
}

# AmazonECSTaskExecutionRolePolicy covers ecr:BatchGetImage /
# GetDownloadUrlForLayer / BatchCheckLayerAvailability (account-wide)
# and logs:CreateLogStream / PutLogEvents on the log group — same as
# fargate-api's exec role.
resource "aws_iam_role_policy_attachment" "etl_exec" {
  role       = aws_iam_role.etl_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "etl_exec_ssm" {
  statement {
    sid    = "ReadSSMSecrets"
    effect = "Allow"
    actions = [
      "ssm:GetParameters",
      "ssm:GetParameter",
    ]
    resources = [var.ssm_pg_password_arn]
  }

  statement {
    sid       = "KMSDecrypt"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "etl_exec_ssm" {
  name   = "ssm-read"
  role   = aws_iam_role.etl_exec.id
  policy = data.aws_iam_policy_document.etl_exec_ssm.json
}

# ------------------------------------------------------------------
# IAM — task role (runtime): S3 rw + KMS + SNS publish + EFS rw + logs
# Split role-policy style mirrors fargate-api (one policy per concern).
# ------------------------------------------------------------------

resource "aws_iam_role" "etl_task" {
  name               = "${local.name_prefix}-etl"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json

  tags = var.tags
}

# S3 — least-privilege by prefix: reads uploads/ + ref/, reads+writes+deletes
# parquet/ (the orchestrator only operates under those three prefixes).
data "aws_iam_policy_document" "etl_task_s3" {
  statement {
    sid    = "ListBucket"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetBucketLocation",
    ]
    resources = [var.etl_bucket_arn]
  }

  statement {
    sid     = "ReadInputs"
    effect  = "Allow"
    actions = ["s3:GetObject"]
    resources = [
      "${var.etl_bucket_arn}/uploads/*",
      "${var.etl_bucket_arn}/ref/*",
      "${var.etl_bucket_arn}/parquet/*",
    ]
  }

  statement {
    sid    = "WriteParquet"
    effect = "Allow"
    actions = [
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = ["${var.etl_bucket_arn}/parquet/*"]
  }
}

resource "aws_iam_role_policy" "etl_task_s3" {
  name   = "s3-readwrite"
  role   = aws_iam_role.etl_task.id
  policy = data.aws_iam_policy_document.etl_task_s3.json
}

# KMS — Decrypt for SSE-KMS bucket + SNS reads; GenerateDataKey for the
# SNS SSE-KMS publish path (publisher must be able to generate the data
# key on the topic's CMK — same CMK here).
data "aws_iam_policy_document" "etl_task_kms" {
  statement {
    sid    = "KMSUse"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey",
      "kms:GenerateDataKeyPair",
      "kms:GenerateDataKeyPairWithoutPlaintext",
      "kms:GenerateDataKeyWithoutPlaintext",
    ]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "etl_task_kms" {
  name   = "kms-use"
  role   = aws_iam_role.etl_task.id
  policy = data.aws_iam_policy_document.etl_task_kms.json
}

# SNS — best-effort failure publish.
data "aws_iam_policy_document" "etl_task_sns" {
  statement {
    sid       = "PublishFailures"
    effect    = "Allow"
    actions   = ["sns:Publish"]
    resources = [var.sns_topic_arn]
  }
}

resource "aws_iam_role_policy" "etl_task_sns" {
  name   = "sns-publish"
  role   = aws_iam_role.etl_task.id
  policy = data.aws_iam_policy_document.etl_task_sns.json
}

# EFS — RW (ClientWrite IS granted, unlike fargate-api's read-only).
# Scoped to the specific file-system ARN rather than the wildcard the
# API role uses, since the ETL module receives the exact ARN.
data "aws_iam_policy_document" "etl_task_efs" {
  statement {
    sid    = "EFSReadWrite"
    effect = "Allow"
    actions = [
      "elasticfilesystem:ClientMount",
      "elasticfilesystem:ClientRootAccess",
      "elasticfilesystem:ClientWrite",
    ]
    resources = [var.efs_file_system_arn]
  }
}

resource "aws_iam_role_policy" "etl_task_efs" {
  name   = "efs-readwrite"
  role   = aws_iam_role.etl_task.id
  policy = data.aws_iam_policy_document.etl_task_efs.json
}

# CloudWatch Logs — runtime app code may emit structured logs; the
# awslogs driver itself is authorized via the exec role, this grants
# the task role the same put path for parity with fargate-api.
data "aws_iam_policy_document" "etl_task_logs" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["${aws_cloudwatch_log_group.etl.arn}:*"]
  }
}

resource "aws_iam_role_policy" "etl_task_logs" {
  name   = "logs"
  role   = aws_iam_role.etl_task.id
  policy = data.aws_iam_policy_document.etl_task_logs.json
}

# ------------------------------------------------------------------
# ETL task definition (RunTask on-demand — NO aws_ecs_service)
# ------------------------------------------------------------------

resource "aws_ecs_task_definition" "etl" {
  family                   = "${local.name_prefix}-etl"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  # 4 vCPU / 8 GB start. The aggregator's memory_limit is env-driven
  # (DUCKDB_MEMORY_LIMIT, default 6GB) and set to 7GB here; the 24M-row
  # barangay GROUP BY at 4 threads OOM'd at 6GB, so threads are pinned to 2
  # (matching the USE.md local-dev benchmark) and the limit raised.
  cpu                = "4096"
  memory             = "8192"
  execution_role_arn = aws_iam_role.etl_exec.arn
  task_role_arn      = aws_iam_role.etl_task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  volume {
    name = "parquet"
    efs_volume_configuration {
      file_system_id     = var.efs_file_system_id
      transit_encryption = "ENABLED"
      authorization_config {
        access_point_id = var.efs_access_point_id
        iam             = "ENABLED"
      }
    }
  }

  # RESULTS_KEY, PRECINCTS_KEY, and JOB_ID are deliberately NOT in the
  # env block: the S3.6 Lambda overrides them per run via
  # containerOverrides.environment at RunTask time. Pinning defaults here
  # would leave a stale value when the orchestrator ran without an
  # override (it would exit 2 on missing required env instead).
  container_definitions = jsonencode([
    {
      name      = "etl"
      image     = "${var.ecr_etl_uri}:${var.etl_image_tag}"
      essential = true

      mountPoints = [
        {
          sourceVolume  = "parquet"
          containerPath = var.parquet_base_path
          readOnly      = false
        }
      ]

      environment = [
        { name = "S3_BUCKET", value = var.etl_bucket_name },
        # The orchestrator regenerates /tmp/contest-names.json from this CSV
        # (run_etl_job.py generate_contest_names) — contest.csv is the single
        # upload source for contest names.
        { name = "CONTEST_CSV_KEY", value = "ref/contest.csv" },
        { name = "PARQUET_BASE_PATH", value = var.parquet_base_path },
        { name = "REDIS_URL", value = "redis://${var.redis_endpoint}:6379" },
        { name = "PGHOST", value = var.aurora_endpoint },
        { name = "PGDATABASE", value = var.aurora_db_name },
        { name = "PGUSER", value = "ppcrv_admin" },
        { name = "ETL_VERSION", value = "1" },
        { name = "SNS_TOPIC_ARN", value = var.sns_topic_arn },
        { name = "AWS_DEFAULT_REGION", value = var.region },
        # DuckDB knobs: Fargate ephemeral SSD is ~30x lower latency than EFS
        # for DuckDB spill; /tmp is per-task ephemeral (~30GB free) and needs
        # no cleanup. DUCKDB_WRITE_THREADS=1 makes the Hive-partitioned COPY
        # emit one Parquet file per contest_code partition (DuckDB writes one
        # file per thread per directory). DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES
        # (default 100) would otherwise fragment ~5,645 partitions across a
        # 100-file rotation window; with ORDER BY contest_code making each
        # partition contiguous, this collapses ~156K files to ~34K and cuts the
        # staging->S3 / S3->EFS / seed phases ~linearly.
        # DUCKDB_MEMORY_LIMIT raises the aggregator's memory_limit from its 6GB
        # default to 7GB (within the 8GB task alloc).
        { name = "DUCKDB_TEMP_DIR", value = "/tmp/_duckdb_temp" },
        { name = "DUCKDB_WRITE_THREADS", value = "1" },
        { name = "DUCKDB_PARTITIONED_WRITE_MAX_OPEN_FILES", value = "100000" },
        { name = "DUCKDB_MEMORY_LIMIT", value = "7GB" },
        # ETL_CLOUD_MODE=1 routes the aggregator's Parquet output to /tmp/
        # parquet_staging (Fargate ephemeral SSD) during aggregation, then the
        # orchestrator bulk-copies the staged tree to /mnt/parquet (EFS) in one
        # shutil.copytree pass. EFS's per-file NFS metadata overhead dominated
        # the aggregator wall-time when writing directly (~5,600 files per
        # level × ~3-5ms NFS metadata = ~20-30s added per level, ×6 levels).
        # Local dev (no ETL_CLOUD_MODE env) keeps the direct-write path so
        # USE.md's benchmark + the developer workflow are unchanged.
        { name = "ETL_CLOUD_MODE", value = "1" },
      ]

      secrets = [
        { name = "PGPASSWORD", valueFrom = var.ssm_pg_password_arn },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.etl.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "etl"
        }
      }
    }
  ])

  tags = var.tags
}