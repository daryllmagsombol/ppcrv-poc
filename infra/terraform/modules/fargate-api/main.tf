locals {
  name_prefix = "${var.project}-${var.environment}"

  # EFS is opt-in: when efs_file_system_id == "" the volume block,
  # mountPoints entry, PARQUET_BASE_PATH env, and the EFS-read IAM
  # policy are all absent so the API task definition remains byte-
  # identical to its pre-Slice-3 shape (no spurious rolling redeploy
  # until S3.8 passes the real ids).
  enable_efs = var.enable_efs
}

# ------------------------------------------------------------------
# ECS cluster
# ------------------------------------------------------------------

resource "aws_ecs_cluster" "this" {
  name = var.cluster_name

  setting {
    name  = "containerInsights"
    value = "enabled"
  }

  tags = merge(var.tags, {
    Name = var.cluster_name
  })
}

# ------------------------------------------------------------------
# IAM roles — execution (pulls image + SSM) and task (runtime, logs only)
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

resource "aws_iam_role" "api_exec" {
  name               = "${local.name_prefix}-api-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "api_exec" {
  role       = aws_iam_role.api_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "api_exec_ssm" {
  statement {
    sid    = "ReadSSMSecrets"
    effect = "Allow"
    actions = [
      "ssm:GetParameters",
      "ssm:GetParameter",
    ]
    resources = [
      var.ssm_jwt_arn,
      var.ssm_pg_password_arn,
      var.ssm_default_admin_user_arn,
      var.ssm_default_admin_pass_arn,
    ]
  }

  statement {
    sid       = "KMSDecrypt"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "api_exec_ssm" {
  name   = "ssm-read"
  role   = aws_iam_role.api_exec.id
  policy = data.aws_iam_policy_document.api_exec_ssm.json
}

resource "aws_iam_role" "api_task" {
  name               = "${local.name_prefix}-api-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "api_task_logs" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["${aws_cloudwatch_log_group.api.arn}:*"]
  }
}

resource "aws_iam_role_policy" "api_task_logs" {
  name   = "logs"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task_logs.json
}

# ECS Exec (aws_ecs_service.api has enable_execute_command = true) — the task
# role must permit the SSM Session Manager control/data channels so
# `aws ecs execute-command` can open a session into the running task. Used for
# operational Redis maintenance (e.g. bumping results:version) without direct
# VPC ingress. No kms:Decrypt is needed: exec uses an AWS-managed session key
# unless a customer kmsKeyId is configured on the service (it is not).
data "aws_iam_policy_document" "api_task_exec" {
  statement {
    sid    = "SSMMessages"
    effect = "Allow"
    actions = [
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "api_task_exec" {
  name   = "ecs-exec"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task_exec.json
}

# EFS read-only permission for the API task role. EFS IAM authorizes on
# the file-system ARN (not the access point ARN). ClientMount +
# ClientRootAccess are the read path; ClientWrite is deliberately NOT
# granted, so writes are blocked at the IAM layer in addition to the
# container-level read_only mount — read-ness is enforced two ways.
# count-gated so no policy is created when EFS is disabled (S3.2).
data "aws_iam_policy_document" "api_task_efs_read" {
  statement {
    sid    = "EFSReadOnly"
    effect = "Allow"
    actions = [
      "elasticfilesystem:ClientMount",
      "elasticfilesystem:ClientRootAccess",
    ]
    resources = ["arn:aws:elasticfilesystem:${var.region}:*:file-system/*"]
  }
}

resource "aws_iam_role_policy" "api_task_efs_read" {
  count  = local.enable_efs ? 1 : 0
  name   = "efs-read"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task_efs_read.json
}

# ------------------------------------------------------------------
# ETL dashboard (admin page): presign uploads into the ETL bucket,
# invoke the trigger Lambda (manual runs), and DescribeTasks for run
# status. Scoped to the exact ETL bucket / Lambda / cluster.
# ------------------------------------------------------------------
data "aws_iam_policy_document" "api_task_etl" {
  statement {
    sid       = "EtlUploadPresign"
    effect    = "Allow"
    actions   = ["s3:PutObject"]
    resources = ["${var.etl_bucket_arn}/uploads/*", "${var.etl_bucket_arn}/ref/*"]
  }

  # Presigned PUTs are authorized against the SIGNER's permissions at
  # upload time. The bucket's default encryption is SSE-KMS (secrets
  # CMK, no bucket key), so writing an object requires the signer to
  # hold kms:GenerateDataKey — without it S3 answers 403 on the PUT.
  # GenerateDataKey alone covers the upload path (no Decrypt needed).
  statement {
    sid       = "EtlUploadKms"
    effect    = "Allow"
    actions   = ["kms:GenerateDataKey"]
    resources = [var.kms_key_arn]
  }

  statement {
    sid       = "InvokeEtlTrigger"
    effect    = "Allow"
    actions   = ["lambda:InvokeFunction"]
    resources = [var.etl_trigger_lambda_arn]
  }

  statement {
    sid       = "DescribeEtlTasks"
    effect    = "Allow"
    actions   = ["ecs:DescribeTasks"]
    resources = [var.ecs_cluster_arn]
  }
}

resource "aws_iam_role_policy" "api_task_etl" {
  name   = "etl-dashboard"
  role   = aws_iam_role.api_task.id
  policy = data.aws_iam_policy_document.api_task_etl.json
}

# ------------------------------------------------------------------
# Log groups
# ------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/${local.name_prefix}-api"
  retention_in_days = 14

  tags = var.tags
}

resource "aws_cloudwatch_log_group" "reset" {
  name              = "/ecs/${local.name_prefix}-reset"
  retention_in_days = 14

  tags = var.tags
}

# ------------------------------------------------------------------
# API task definition
# ------------------------------------------------------------------

resource "aws_ecs_task_definition" "api" {
  family                   = "${local.name_prefix}-api"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.api_exec.arn
  task_role_arn            = aws_iam_role.api_task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  # Read-only EFS volume — only emitted when EFS is wired (S3.8).
  dynamic "volume" {
    for_each = local.enable_efs ? [1] : []
    content {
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
  }

  container_definitions = jsonencode([
    merge(
      {
        name      = "api"
        image     = "${var.ecr_api_uri}:${var.image_tag}"
        essential = true

        portMappings = [
          { containerPort = 3001, protocol = "tcp" }
        ]

        # Existing env is emitted unchanged first; PARQUET_BASE_PATH is
        # appended only when EFS is enabled so the disabled-state JSON is
        # byte-identical to the pre-Slice-3 task def. concat with [] is a
        # no-op on the 6-item list.
        environment = concat(
          [
            { name = "NODE_ENV", value = "production" },
            { name = "PGDATABASE", value = var.project },
            { name = "PGUSER", value = "ppcrv_admin" },
            { name = "PGHOST", value = var.aurora_endpoint },
            { name = "REDIS_URL", value = "redis://${var.redis_endpoint}:6379" },
            { name = "JWT_EXPIRES_IN", value = "24h" },
            # Contest name mapping bundled into the image at /app/data/
            # contest-names.json (see apps/api/Dockerfile COPY layer). Without
            # this the API falls back to contest_code as the display name.
            { name = "CONTEST_NAMES_PATH", value = "/app/data/contest-names.json" },
            # ETL dashboard (admin) — see modules/etl-trigger manual mode.
            { name = "ETL_S3_BUCKET", value = var.etl_bucket_name },
            { name = "ETL_TRIGGER_LAMBDA_NAME", value = var.etl_trigger_lambda_name },
            { name = "ETL_ACTIONS_ENABLED", value = "true" },
            { name = "ECS_CLUSTER", value = var.cluster_name },
            { name = "AWS_REGION", value = var.region },
          ],
          local.enable_efs ? [{ name = "PARQUET_BASE_PATH", value = "${var.parquet_base_path}/current" }] : []
        )

        secrets = [
          { name = "JWT_SECRET", valueFrom = var.ssm_jwt_arn },
          { name = "PGPASSWORD", valueFrom = var.ssm_pg_password_arn },
          { name = "DEFAULT_ADMIN_USERNAME", valueFrom = var.ssm_default_admin_user_arn },
          { name = "DEFAULT_ADMIN_PASSWORD", valueFrom = var.ssm_default_admin_pass_arn },
        ]

        logConfiguration = {
          logDriver = "awslogs"
          options = {
            "awslogs-group"         = aws_cloudwatch_log_group.api.name
            "awslogs-region"        = var.region
            "awslogs-stream-prefix" = "api"
          }
        }

        healthCheck = {
          command     = ["CMD-SHELL", "node -e \"require('http').get({host:'127.0.0.1',port:3001,path:'/healthz'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))\" || exit 1"]
          interval    = 30
          timeout     = 5
          retries     = 3
          startPeriod = 60
        }
      },
      # mountPoints key is added only when EFS is enabled. merge() with
      # an empty map reproduces the base object verbatim (key order and
      # content preserved), so when disabled the container def is
      # byte-identical to the pre-Slice-3 task def → no rolling redeploy.
      local.enable_efs ? {
        mountPoints = [
          {
            sourceVolume  = "parquet"
            containerPath = var.parquet_base_path
            readOnly      = true
          }
        ]
      } : {}
    )
  ])

  tags = var.tags
}

resource "aws_ecs_service" "api" {
  name                               = "${local.name_prefix}-api"
  cluster                            = aws_ecs_cluster.this.id
  task_definition                    = aws_ecs_task_definition.api.arn
  desired_count                      = var.desired_count
  launch_type                        = "FARGATE"
  health_check_grace_period_seconds  = 120
  enable_execute_command             = true
  deployment_maximum_percent         = 200
  deployment_minimum_healthy_percent = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [var.api_sg_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = var.alb_target_group_arn
    container_name   = "api"
    container_port   = 3001
  }

  tags = var.tags

  depends_on = [aws_ecs_task_definition.api]

  # desired_count is owned by Application Auto Scaling (see ecs_autoscaling.tf at
  # the root). Without this, every `terraform apply` would reset the task count to
  # var.*_desired_count and fight the autoscaler mid-event.
  lifecycle {
    ignore_changes = [desired_count]
  }
}

# ------------------------------------------------------------------
# Reset task — separate task def + separate IAM role.
# Role is scoped ONLY to ssm:GetParameters (same paths as API) +
# rds:CreateDBSnapshot on the specific cluster ARN. Explicitly NOT
# granted to the running API role so a compromised API cannot self-wipe.
# CONFIRM env var is NOT set here — supplied via containerOverrides at
# run time.
# ------------------------------------------------------------------

resource "aws_iam_role" "reset_exec" {
  name               = "${local.name_prefix}-reset-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "reset_exec" {
  role       = aws_iam_role.reset_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "reset_exec" {
  statement {
    sid    = "ReadSSMSecrets"
    effect = "Allow"
    actions = [
      "ssm:GetParameters",
      "ssm:GetParameter",
    ]
    resources = [
      var.ssm_pg_password_arn,
      var.ssm_default_admin_user_arn,
      var.ssm_default_admin_pass_arn,
    ]
  }

  statement {
    sid       = "KMSDecrypt"
    effect    = "Allow"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
}

resource "aws_iam_role_policy" "reset_exec" {
  name   = "ssm-read"
  role   = aws_iam_role.reset_exec.id
  policy = data.aws_iam_policy_document.reset_exec.json
}

resource "aws_iam_role" "reset" {
  name               = "${local.name_prefix}-reset"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "reset" {
  statement {
    sid     = "CreateDBClusterSnapshot"
    effect  = "Allow"
    actions = ["rds:CreateDBClusterSnapshot"]
    resources = [
      "arn:aws:rds:${var.region}:*:cluster:${local.name_prefix}",
      "arn:aws:rds:${var.region}:*:cluster-snapshot:ppcrv-reset-*",
    ]
  }
}

resource "aws_iam_role_policy" "reset" {
  name   = "reset-permissions"
  role   = aws_iam_role.reset.id
  policy = data.aws_iam_policy_document.reset.json
}

resource "aws_ecs_task_definition" "reset" {
  family                   = "${local.name_prefix}-reset"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "256"
  memory                   = "512"
  execution_role_arn       = aws_iam_role.reset_exec.arn
  task_role_arn            = aws_iam_role.reset.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "ARM64"
  }

  container_definitions = jsonencode([
    {
      name      = "reset"
      image     = "${var.ecr_reset_uri}:${var.image_tag}"
      essential = true

      environment = [
        { name = "PGDATABASE", value = var.project },
        { name = "PGUSER", value = "ppcrv_admin" },
        { name = "PGHOST", value = var.aurora_endpoint },
        { name = "REDIS_URL", value = "redis://${var.redis_endpoint}:6379" },
        { name = "RDS_CLUSTER_IDENTIFIER", value = var.aurora_cluster_identifier },
      ]

      # PGPASSWORD + DEFAULT_ADMIN_* come from SSM; CONFIRM deliberately omitted
      secrets = [
        { name = "PGPASSWORD", valueFrom = var.ssm_pg_password_arn },
        { name = "DEFAULT_ADMIN_USERNAME", valueFrom = var.ssm_default_admin_user_arn },
        { name = "DEFAULT_ADMIN_PASSWORD", valueFrom = var.ssm_default_admin_pass_arn },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.reset.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "reset"
        }
      }
    }
  ])

  tags = var.tags
}