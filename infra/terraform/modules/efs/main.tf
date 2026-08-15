locals {
  name_prefix = "${var.project}-${var.environment}"
}

# ------------------------------------------------------------------
# EFS file system — shared Parquet store mounted read-only by the API
# task and read-write by the ETL task. Encrypted with the secrets CMK.
#
# NOTE: prevent_destroy is set because EFS is the API's runtime Parquet
# source and an accidental `terraform destroy` would wipe the in-cloud
# copy. Parquet IS reproducible — it is mirrored to the S3 `parquet/`
# prefix by the ETL task, so a managed rebuild is `terraform apply`
# (recreates the FS) followed by re-running the ETL job to regenerate
# the Parquet mirror from S3.
# ------------------------------------------------------------------

resource "aws_efs_file_system" "this" {
  encrypted      = true
  kms_key_id     = var.kms_key_arn
  creation_token = "${local.name_prefix}-etl"

  lifecycle {
    prevent_destroy = true
  }

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-etl"
  })
}

# One mount target per private subnet AZ — EFS mount targets are
# AZ-scoped; both private subnets get one so any task in a private
# subnet can mount via the in-AZ ENI.
resource "aws_efs_mount_target" "this" {
  count = length(var.private_subnet_ids)

  file_system_id  = aws_efs_file_system.this.id
  subnet_id       = var.private_subnet_ids[count.index]
  security_groups = [var.efs_sg_id]
}

# Access point enforcing the /parquet root path + posix identity shared
# by the API reader and ETL writer (uid/gid 1001).
resource "aws_efs_access_point" "parquet" {
  file_system_id = aws_efs_file_system.this.id

  root_directory {
    path = "/parquet"
    creation_info {
      owner_uid   = var.posix_uid
      owner_gid   = var.posix_gid
      permissions = "0755"
    }
  }

  posix_user {
    uid = var.posix_uid
    gid = var.posix_gid
  }

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-etl-parquet"
  })
}