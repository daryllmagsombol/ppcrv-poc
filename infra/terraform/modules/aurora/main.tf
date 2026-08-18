locals {
  name_prefix = "${var.project}-${var.environment}"
  db_name     = var.project
}

resource "aws_db_subnet_group" "this" {
  name       = "${local.name_prefix}-subnet-group"
  subnet_ids = var.subnet_ids

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-subnet-group"
  })
}

resource "aws_rds_cluster_parameter_group" "this" {
  name        = "${local.name_prefix}-pg16-params"
  family      = "aurora-postgresql16"
  description = "PPCRV prod Aurora PG16 parameter group"

  parameter {
    name  = "log_statement"
    value = "none"
  }

  parameter {
    name  = "log_min_duration_statement"
    value = "1000"
  }

  tags = var.tags
}

resource "aws_rds_cluster" "this" {
  cluster_identifier              = local.name_prefix
  engine                          = "aurora-postgresql"
  engine_version                  = "16.14"
  db_cluster_parameter_group_name = aws_rds_cluster_parameter_group.this.name
  db_subnet_group_name            = aws_db_subnet_group.this.name
  vpc_security_group_ids          = [var.aurora_sg_id]

  master_username = "ppcrv_admin"
  master_password = var.aurora_master_password
  database_name   = local.db_name

  serverlessv2_scaling_configuration {
    min_capacity = var.aurora_min_acu
    max_capacity = var.aurora_max_acu
  }

  deletion_protection       = true
  skip_final_snapshot       = false
  final_snapshot_identifier = "${local.name_prefix}-final"

  backup_retention_period = 7
  storage_encrypted       = true
  kms_key_id              = var.kms_key_arn

  # Data API — enables the RDS/Aurora Query Editor (console SQL) without a
  # public IP or bastion. IAM-authenticated connectionless HTTP endpoint.
  enable_http_endpoint = true
  apply_immediately    = true

  enabled_cloudwatch_logs_exports = ["postgresql"]

  tags = merge(var.tags, {
    Name = local.name_prefix
  })
}

resource "aws_rds_cluster_instance" "this" {
  cluster_identifier   = aws_rds_cluster.this.id
  identifier           = "${local.name_prefix}-instance-1"
  instance_class       = "db.serverless"
  engine               = aws_rds_cluster.this.engine
  db_subnet_group_name = aws_db_subnet_group.this.name

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-instance-1"
  })
}

# Secrets Manager secret for the RDS/Aurora Query Editor (Data API). The Query
# Editor authenticates over the Data API using this secret's credentials, so the
# engineer can run SQL from the console against the private cluster — no bastion,
# no public IP, no DBeaver. username/password mirror the Aurora master user.
resource "aws_secretsmanager_secret" "query_editor" {
  name        = "${local.name_prefix}-query-editor"
  description = "Aurora master credentials for the RDS/Aurora Query Editor (Data API)"
  kms_key_id  = var.kms_key_arn

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-query-editor"
  })
}

resource "aws_secretsmanager_secret_version" "query_editor" {
  secret_id = aws_secretsmanager_secret.query_editor.id
  secret_string = jsonencode({
    username = "ppcrv_admin"
    password = var.aurora_master_password
    engine   = "postgres"
    host     = aws_rds_cluster.this.endpoint
    port     = aws_rds_cluster.this.port
    dbname   = local.db_name
  })
}

