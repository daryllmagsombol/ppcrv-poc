variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "region" {
  type = string
}

# The ETL task reuses the SAME ECS cluster created by the fargate-api
# module (no aws_ecs_service is created here — RunTask on demand). Passed
# in for composition clarity; no resource in this module references it
# directly (the RunTask caller in S3.6 supplies the cluster).
variable "cluster_name" {
  type = string
}

variable "etl_image_tag" {
  description = "Git SHA tag of the ETL Docker image in ECR (bumped per ETL deploy)"
  type        = string
}

variable "ecr_etl_uri" {
  description = "ECR repository URI for the ppcrv/etl image"
  type        = string
}

variable "efs_file_system_id" {
  description = "EFS file system id for the RW Parquet volume mount"
  type        = string
}

variable "efs_file_system_arn" {
  description = "EFS file system ARN — used to scope the task role's elasticfilesystem:Client* grant"
  type        = string
}

variable "efs_access_point_id" {
  description = "EFS access point id for the /parquet mount (RW on the ETL task)"
  type        = string
}

variable "parquet_base_path" {
  description = "Container path the EFS Parquet volume is mounted at (RW on the ETL task vs read-only on the API task)"
  type        = string
  default     = "/mnt/parquet"
}

variable "etl_bucket_name" {
  description = "ETL S3 bucket name (operator uploads + ref + parquet + athena-results)"
  type        = string
}

variable "etl_bucket_arn" {
  description = "ETL S3 bucket ARN — scopes the task role's S3 grants (prefix-scoped: uploads/, ref/, parquet/)"
  type        = string
}

variable "redis_endpoint" {
  description = "ElastiCache Redis primary endpoint address (private)"
  type        = string
}

variable "aurora_endpoint" {
  description = "Aurora Serverless v2 cluster writer endpoint (private)"
  type        = string
}

variable "aurora_db_name" {
  description = "Aurora database name (e.g. ppcrv)"
  type        = string
}

variable "ssm_pg_password_arn" {
  description = "SSM parameter ARN for the Aurora ppcrv_admin password (resolved into the PGPASSWORD secret)"
  type        = string
}

variable "kms_key_arn" {
  description = "KMS CMK ARN used for SSM SecureString decrypt + SSE-KMS bucket + SSE-KMS SNS publish"
  type        = string
}

variable "sns_topic_arn" {
  description = "SNS topic ARN for best-effort ETL failure publish"
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}