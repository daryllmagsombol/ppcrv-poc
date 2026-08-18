resource "aws_kms_key" "secrets" {
  description             = "KMS CMK for PPCRV prod SSM SecureString secrets"
  enable_key_rotation     = true
  deletion_window_in_days = 30

  tags = merge(var.tags, {
    Name = "${var.project}-${var.environment}-secrets-cmk"
  })
}

resource "random_password" "jwt_secret" {
  length  = 48
  special = false
}

resource "random_password" "aurora_master_password" {
  length  = 32
  special = true
}

# Note: pg-password SSM param holds the SAME value as aurora_master_password.
# The API connects as Aurora master user (ppcrv_admin) with PGPASSWORD from
# /ppcrv/prod/pg-password — so the two must match. See plan Task 2.5.

resource "random_password" "default_admin_password" {
  length  = 24
  special = true
}

resource "random_password" "origin_verify" {
  length      = 32
  special     = false
  min_lower   = 1
  min_upper   = 1
  min_numeric = 1
}

resource "aws_ssm_parameter" "jwt_secret" {
  name        = "/${var.project}/${var.environment}/jwt-secret"
  type        = "SecureString"
  value       = random_password.jwt_secret.result
  key_id      = aws_kms_key.secrets.key_id
  description = "JWT signing secret (>= 32 chars) injected into the API Fargate task"

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "aurora_master_password" {
  name        = "/${var.project}/${var.environment}/aurora-master-password"
  type        = "SecureString"
  value       = random_password.aurora_master_password.result
  key_id      = aws_kms_key.secrets.key_id
  description = "Aurora Serverless v2 master password"

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "pg_password" {
  name        = "/${var.project}/${var.environment}/pg-password"
  type        = "SecureString"
  value       = random_password.aurora_master_password.result
  key_id      = aws_kms_key.secrets.key_id
  description = "Postgres connection password (PGPASSWORD env in the API task). Equals /ppcrv/prod/aurora-master-password — the API connects as ppcrv_admin."

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "default_admin_user" {
  name        = "/${var.project}/${var.environment}/default-admin-user"
  type        = "SecureString"
  value       = var.default_admin_username
  key_id      = aws_kms_key.secrets.key_id
  description = "Default admin username seeded on first API boot"

  lifecycle {
    ignore_changes = [value]
  }
}

resource "aws_ssm_parameter" "default_admin_password" {
  name        = "/${var.project}/${var.environment}/default-admin-password"
  type        = "SecureString"
  value       = random_password.default_admin_password.result
  key_id      = aws_kms_key.secrets.key_id
  description = "Default admin password seeded on first API boot"

  lifecycle {
    ignore_changes = [value]
  }
}