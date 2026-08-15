locals {
  name_prefix = "${var.project}-${var.environment}"
}

# ------------------------------------------------------------------
# CloudWatch log group
# ------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "load_ref" {
  name              = "/ecs/${local.name_prefix}-load-ref"
  retention_in_days = 14

  tags = merge(var.tags, {
    Name = "/ecs/${local.name_prefix}-load-ref"
  })
}

# ------------------------------------------------------------------
# IAM — execution role (ECR pull + SSM PG password decrypt + logs)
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

resource "aws_iam_role" "exec" {
  name               = "${local.name_prefix}-load-ref-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json

  tags = var.tags
}

# AmazonECSTaskExecutionRolePolicy covers ecr:BatchGetImage /
# GetDownloadUrlForLayer / BatchCheckLayerAvailability (account-wide)
# and logs:CreateLogStream / PutLogEvents.
resource "aws_iam_role_policy_attachment" "exec" {
  role       = aws_iam_role.exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "exec_ssm" {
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

resource "aws_iam_role_policy" "exec_ssm" {
  name   = "ssm-read"
  role   = aws_iam_role.exec.id
  policy = data.aws_iam_policy_document.exec_ssm.json
}

# ------------------------------------------------------------------
# IAM — task role (runtime): read-only on the ETL bucket's ref/ prefix
# (SSE-KMS decrypt for the bucket read) + CloudWatch logs. No Put/Delete,
# no ListBucket, no SNS, no EFS.
# ------------------------------------------------------------------

resource "aws_iam_role" "task" {
  name               = "${local.name_prefix}-load-ref"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json

  tags = var.tags
}

data "aws_iam_policy_document" "task_s3" {
  statement {
    sid       = "ReadRefObjects"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${var.etl_bucket_arn}/ref/*"]
  }

  statement {
    sid       = "GetBucketLocation"
    effect    = "Allow"
    actions   = ["s3:GetBucketLocation"]
    resources = [var.etl_bucket_arn]
  }
}

resource "aws_iam_role_policy" "task_s3" {
  name   = "s3-read"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_s3.json
}

data "aws_iam_policy_document" "task_kms" {
  statement {
    sid    = "KMSDecrypt"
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

resource "aws_iam_role_policy" "task_kms" {
  name   = "kms-decrypt"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_kms.json
}

data "aws_iam_policy_document" "task_logs" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["${aws_cloudwatch_log_group.load_ref.arn}:*"]
  }
}

resource "aws_iam_role_policy" "task_logs" {
  name   = "logs"
  role   = aws_iam_role.task.id
  policy = data.aws_iam_policy_document.task_logs.json
}

# ------------------------------------------------------------------
# ECS task definition — one-shot (RunTask on-demand, NO aws_ecs_service)
#
# Reuses the SAME ETL image built in S3.1 (ECR ppcrv/etl). The S3.1
# Dockerfile pins ENTRYPOINT ["python","scripts/run_etl_job.py"] with NO
# CMD, so an ECS `command` override alone would append to ENTRYPOINT
# rather than replace it. ECS container definitions support overriding
# BOTH the image's ENTRYPOINT (`entryPoint`) and CMD (`command`). We pin
# `entryPoint = ["python"]` and `command = ["scripts/load_ref_data.py",
# "--from-s3", "s3://...", "--fresh"]` so the container runs the
# alternate ref-loader entrypoint from the same image — the standard
# "one image, multiple commands" ECS pattern. The S3.1 Dockerfile stays
# untouched (avoid re-reviewing S3.1).
# ------------------------------------------------------------------

resource "aws_ecs_task_definition" "load_ref" {
  family                   = "${local.name_prefix}-load-ref"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  # Ref data loading is light (4 small CSVs into 4 small tables): 1 vCPU, 2 GB.
  cpu                = "1024"
  memory             = "2048"
  execution_role_arn = aws_iam_role.exec.arn
  task_role_arn      = aws_iam_role.task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([
    {
      name      = "load-ref"
      image     = "${var.ecr_etl_uri}:${var.etl_image_tag}"
      essential = true

      entryPoint = ["python"]
      command = [
        "scripts/load_ref_data.py",
        "--from-s3",
        "s3://${var.etl_bucket_name}/ref/",
        "--fresh",
      ]

      environment = [
        { name = "PGHOST", value = var.aurora_endpoint },
        { name = "PGDATABASE", value = var.aurora_db_name },
        { name = "PGUSER", value = "ppcrv_admin" },
        { name = "AWS_DEFAULT_REGION", value = var.region },
      ]

      secrets = [
        { name = "PGPASSWORD", valueFrom = var.ssm_pg_password_arn },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.load_ref.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "load-ref"
        }
      }
    }
  ])

  tags = var.tags
}