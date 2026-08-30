locals {
  name_prefix = "${var.project}-${var.environment}"
  fn_name     = "${local.name_prefix}-etl-trigger"
}

data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

# ------------------------------------------------------------------
# IAM role — trust lambda.amazonaws.com. Inline one-policy-per-concern
# (mirrors fargate-api/api_task_logs + fargate-etl/etl_task_* style;
# no AWSLambdaBasicExecutionRole / AWSLambdaVPCAccessExecutionRole
# managed attachments anywhere else in the codebase).
# ------------------------------------------------------------------

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "this" {
  name               = local.fn_name
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json

  tags = merge(var.tags, {
    Name = local.fn_name
  })
}

# CloudWatch Logs — Lambda needs CreateLogGroup on first invoke (the
# /aws/lambda/<name> group is not Terraform-owned here) plus
# CreateLogStream / PutLogEvents for every invocation.
data "aws_iam_policy_document" "logs" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["arn:aws:logs:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:log-group:/aws/lambda/${local.fn_name}:*"]
  }
}

resource "aws_iam_role_policy" "logs" {
  name   = "logs"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.logs.json
}

# VPC Lambda — attach/manage ENIs in the private subnets. Equivalent to
# the AWSLambdaVPCAccessExecutionRole managed policy's network leg.
data "aws_iam_policy_document" "vpc_networking" {
  statement {
    sid    = "VpcNetworking"
    effect = "Allow"
    actions = [
      "ec2:CreateNetworkInterface",
      "ec2:DescribeNetworkInterfaces",
      "ec2:DeleteNetworkInterface",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "vpc_networking" {
  name   = "vpc-networking"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.vpc_networking.json
}

# S3 — head_object existence check of uploads/results.csv +
# uploads/precincts.csv. head_object authorizes on s3:GetObject (there is
# no separate s3:HeadObject action); ListBucket is NOT needed for HEAD.
data "aws_iam_policy_document" "s3_check" {
  statement {
    sid    = "HeadBothInputs"
    effect = "Allow"
    actions = [
      "s3:GetObject",
    ]
    resources = [
      "${var.etl_bucket_arn}/uploads/*",
    ]
  }
}

resource "aws_iam_role_policy" "s3_check" {
  name   = "s3-check"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.s3_check.json
}

# ECS — RunTask the ETL task def. iam:PassRole on BOTH the ETL exec + task
# roles (RunTask with network config passes those roles to ECS).
# The Resource list is already least-privilege (only the 2 ETL role ARNs),
# so no iam:PassedToService condition is needed — and the condition was
# actively breaking the policy at runtime: RunTask's context value for
# iam:PassedToService doesn't match a StringEquals="ecs.amazonaws.com"
# check (IAM Policy Simulator: implicitDeny, MissingContextValues=[iam:PassedToService]).
# The scope-to-resource ARN alone is sufficient defense-in-depth.
data "aws_iam_policy_document" "ecs_run_task" {
  statement {
    sid    = "RunTask"
    effect = "Allow"
    actions = [
      "ecs:RunTask",
    ]
    resources = [
      var.ecs_task_definition_arn,
      var.ref_task_definition_arn,
    ]
  }

  statement {
    sid    = "PassRole"
    effect = "Allow"
    actions = [
      "iam:PassRole",
    ]
    resources = [
      var.etl_exec_role_arn,
      var.etl_task_role_arn,
      var.ref_exec_role_arn,
      var.ref_task_role_arn,
    ]
  }
}

resource "aws_iam_role_policy" "ecs_run_task" {
  name   = "ecs-run-task"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.ecs_run_task.json
}

# SNS — best-effort failure publish to the etl-failures topic.
data "aws_iam_policy_document" "sns_publish" {
  statement {
    sid       = "PublishFailures"
    effect    = "Allow"
    actions   = ["sns:Publish"]
    resources = [var.sns_topic_arn]
  }
}

resource "aws_iam_role_policy" "sns_publish" {
  name   = "sns-publish"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.sns_publish.json
}

# KMS — covers SSE-KMS bucket head/get (kms:Decrypt) + SSE-KMS SNS
# publish data-key generation + Lambda env-var encryption-at-rest decrypt
# (kms_key_arn on the function below). Same CMK action set as
# fargate-etl/etl_task_kms.
data "aws_iam_policy_document" "kms" {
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

resource "aws_iam_role_policy" "kms" {
  name   = "kms-use"
  role   = aws_iam_role.this.id
  policy = data.aws_iam_policy_document.kms.json
}

# ------------------------------------------------------------------
# Lambda zip — built from apps/etl/lambda/ (index.py + requirements.txt
# + the operator-populated vendor/ dir). archive_file ONLY executes at
# terraform apply (validate/plan do not require vendor/ to be populated).
# PYTHONPATH=/var/task/vendor lets the bundled redis import resolve.
# ------------------------------------------------------------------

data "archive_file" "lambda_zip" {
  type        = "zip"
  source_dir  = var.lambda_source_dir
  output_path = "${path.module}/build/lambda.zip"
}

# ------------------------------------------------------------------
# Lambda function — VPC-attached (private subnets + lambda_sg) for Redis
# reachability (redis_sg 6379 ingress from lambda_sg added in S3.2).
# Env-var encryption at rest reuses the secrets CMK.
# ------------------------------------------------------------------

resource "aws_lambda_function" "this" {
  function_name = local.fn_name
  runtime       = "python3.12"
  handler       = "index.handler"
  role          = aws_iam_role.this.arn

  filename         = data.archive_file.lambda_zip.output_path
  source_code_hash = data.archive_file.lambda_zip.output_base64sha256

  timeout     = 30
  memory_size = 256

  vpc_config {
    subnet_ids         = var.lambda_subnet_ids
    security_group_ids = [var.lambda_sg_id]
  }

  environment {
    variables = {
      S3_BUCKET                   = var.etl_bucket_id
      REDIS_URL                   = var.redis_url
      ECS_CLUSTER                 = var.ecs_cluster
      ECS_TASK_DEFINITION_ARN     = var.ecs_task_definition_arn
      ECS_REF_TASK_DEFINITION_ARN = var.ref_task_definition_arn
      ECS_SUBNETS                 = var.ecs_subnets
      ECS_SG                      = var.ecs_sg
      SNS_TOPIC_ARN               = var.sns_topic_arn
      PYTHONPATH                  = "/var/task/vendor"
    }
  }

  kms_key_arn = var.kms_key_arn

  tags = merge(var.tags, {
    Name = local.fn_name
  })
}

# ------------------------------------------------------------------
# Resource-based invoke permission for the API task role (manual mode).
#
# The identity-based grant (api_task_etl policy in fargate-api) has been
# verified correct via get-role-policy AND simulate-principal-policy,
# yet Lambda consistently answered "no identity-based policy allows"
# for this principal across fresh task credentials (2026-08-30) while
# the S3/KMS statements of the SAME inline policy worked — a stuck
# identity-policy evaluation path at the Lambda service for this role.
# The resource-based allow is evaluated at the function side and is
# independent of that path. Principal is pinned to the single API task
# role — never '*'.
# ------------------------------------------------------------------

resource "aws_lambda_permission" "allow_api_task" {
  statement_id  = "AllowApiTaskInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.this.function_name
  principal     = var.api_task_role_arn
}

