locals {
  name_prefix           = "${var.project}-${var.environment}"
  bucket_name           = "${var.project}-etl-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.name}"
  glue_catalog_arn      = "arn:aws:glue:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:catalog"
  glue_database_arn     = "arn:aws:glue:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:database/${var.project}"
  glue_table_arn        = "arn:aws:glue:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:table/${var.project}/*"
  crawler_log_group_arn = "arn:aws:logs:${data.aws_region.current.name}:${data.aws_caller_identity.current.account_id}:log-group:/aws-glue/crawlers:*"
}

data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

# ------------------------------------------------------------------
# S3 bucket — ETL data lake.
#   uploads/        operator-uploaded CSVs (consumed immediately by ETL)
#   parquet/        canonical aggregation output (Athena source + durability mirror)
#   athena-results/ Athena query output
#   ref/            ref-data CSVs (no lifecycle — kept until operator deletes)
# Versioning on, SSE-KMS (secrets CMK), all public access blocked.
# ------------------------------------------------------------------

resource "aws_s3_bucket" "this" {
  bucket = local.bucket_name

  tags = merge(var.tags, {
    Name = local.bucket_name
  })
}

resource "aws_s3_bucket_ownership_controls" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = var.kms_key_id
    }
  }
}

resource "aws_s3_bucket_public_access_block" "this" {
  bucket = aws_s3_bucket.this.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "this" {
  bucket = aws_s3_bucket.this.id

  versioning_configuration {
    status = "Enabled"
  }
}

# ------------------------------------------------------------------
# CORS — the admin dashboard uploads CSVs browser-direct with presigned
# PUT URLs (Content-Type: text/csv is not a CORS-safelisted value, so
# the browser preflights). Without a rule the preflight fails with
# "No 'Access-Control-Allow-Origin' header". Origins are pinned to the
# app origin(s) via var.cors_allowed_origins — never '*'.
# ------------------------------------------------------------------

resource "aws_s3_bucket_cors_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  cors_rule {
    allowed_headers = ["*"]
    allowed_methods = ["PUT"]
    allowed_origins = var.cors_allowed_origins
    max_age_seconds = 3000
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "this" {
  bucket = aws_s3_bucket.this.id

  # uploads/ — CSVs are consumed by the ETL task immediately; expire after 30d
  # to keep the bucket cheap. Old versions are not retained long-term.
  rule {
    id     = "uploads"
    status = "Enabled"

    filter {
      prefix = "uploads/"
    }

    expiration {
      days = 30
    }
  }

  # athena-results/ — Athena query output is throwaway; expire after 30d.
  rule {
    id     = "athena-results"
    status = "Enabled"

    filter {
      prefix = "athena-results/"
    }

    expiration {
      days = 30
    }
  }

  # parquet/ — canonical aggregation output (Athena source + durability
  # mirror). Current versions are NEVER expired. Noncurrent versions
  # (from `aws s3 sync` overwrites) expire after 90d, matching the
  # state-bootstrap bucket's keep-current + retire-old policy.
  rule {
    id     = "parquet"
    status = "Enabled"

    filter {
      prefix = "parquet/"
    }

    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

# ------------------------------------------------------------------
# Athena workgroup — ad-hoc read-only queries over the Glue catalog.
# Caller identity is used (no dedicated role); the workgroup enforces
# its result location so queries never leak outside the bucket.
# ------------------------------------------------------------------

resource "aws_athena_workgroup" "this" {
  name  = local.name_prefix
  state = "ENABLED"

  configuration {
    enforce_workgroup_configuration    = true
    publish_cloudwatch_metrics_enabled = true

    result_configuration {
      output_location = "s3://${aws_s3_bucket.this.bucket}/athena-results/"
    }
  }

  tags = merge(var.tags, {
    Name = local.name_prefix
  })
}

# ------------------------------------------------------------------
# Glue catalog database — crawled (NOT hand-defined) catalog over
# s3://<bucket>/parquet/. The crawler auto-discovers the 6 level dirs
# and the contest_code=* Hive partitions — no manual Glue table.
# ------------------------------------------------------------------

resource "aws_glue_catalog_database" "this" {
  name        = var.project
  description = "PPCRV election results Parquet catalog (crawled from s3://${aws_s3_bucket.this.bucket}/parquet/)"

  tags = merge(var.tags, {
    Name = var.project
  })
}

# ------------------------------------------------------------------
# CloudWatch log group for the Glue crawler (pre-created so the
# crawler's logs:CreateLogStream/PutLogEvents grant has an
# Terraform-owned group with retention; matches the ETL/fargate
# 14-day precedent).
# ------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "crawler" {
  name              = "/aws-glue/crawlers"
  retention_in_days = 14

  tags = merge(var.tags, {
    Name = "/aws-glue/crawlers"
  })
}

# ------------------------------------------------------------------
# IAM role for the Glue crawler.
#   - trust glue.amazonaws.com
#   - s3:GetObject / ListBucket / GetBucketLocation on the bucket + parquet/*
#   - glue:Get//Create/Update on the catalog + database + table/*
#   - kms:Decrypt + GenerateDataKey on the secrets CMK (crawler reads
#     SSE-KMS-encrypted parquet)
#   - logs:CreateLogStream / PutLogEvents on /aws-glue/crawlers
# Pattern matches fargate-api (data aws_iam_policy_document + inline
# aws_iam_role_policy).
# ------------------------------------------------------------------

data "aws_iam_policy_document" "glue_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["glue.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "crawler" {
  name               = "${local.name_prefix}-etl-crawler"
  assume_role_policy = data.aws_iam_policy_document.glue_assume.json

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-etl-crawler"
  })
}

data "aws_iam_policy_document" "crawler" {
  statement {
    sid    = "ReadParquet"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:ListBucket",
      "s3:GetBucketLocation",
    ]
    resources = [
      aws_s3_bucket.this.arn,
      "${aws_s3_bucket.this.arn}/parquet/*",
    ]
  }

  statement {
    sid    = "GlueCatalog"
    effect = "Allow"
    actions = [
      "glue:GetDatabase",
      "glue:GetDatabases",
      "glue:GetTable",
      "glue:GetTables",
      "glue:GetTableVersion",
      "glue:GetTableVersions",
      "glue:GetPartition",
      "glue:BatchGetPartition",
      "glue:CreateTable",
      "glue:UpdateTable",
      "glue:GetPartitions",
      "glue:BatchCreatePartition",
      "glue:BatchUpdatePartition",
    ]
    resources = [
      local.glue_catalog_arn,
      local.glue_database_arn,
      local.glue_table_arn,
    ]
  }

  statement {
    sid    = "KMSDecrypt"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey",
    ]
    resources = [var.kms_key_id]
  }

  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = [local.crawler_log_group_arn]
  }
}

resource "aws_iam_role_policy" "crawler" {
  name   = "crawler-permissions"
  role   = aws_iam_role.crawler.id
  policy = data.aws_iam_policy_document.crawler.json
}

# ------------------------------------------------------------------
# Glue crawler — daily 01:00 UTC. Keeps the catalog fresh after the
# ETL task writes new parquet. CRAWL_EVERYTHING recrawls all folders
# each run (capturing both new and overwritten parquet — the upload
# scheme overwrites the same keys, so CRAWL_NEW_FOLDERS_ONLY would
# miss updates). parquet/ is small, so a full recrawl is cheap.
# ------------------------------------------------------------------

resource "aws_glue_crawler" "this" {
  name          = "${local.name_prefix}-parquet"
  database_name = aws_glue_catalog_database.this.name
  role          = aws_iam_role.crawler.arn
  schedule      = "cron(0 1 * * ? *)"

  schema_change_policy {
    update_behavior = "UPDATE_IN_DATABASE"
    delete_behavior = "LOG"
  }

  recrawl_policy {
    recrawl_behavior = "CRAWL_EVERYTHING"
  }

  s3_target {
    path = "s3://${aws_s3_bucket.this.bucket}/parquet/"
  }

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-parquet"
  })
}