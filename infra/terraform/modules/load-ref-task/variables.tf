variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "region" {
  type = string
}

variable "etl_image_tag" {
  description = "Git SHA tag of the ETL Docker image in ECR — reused from the S3.1 ETL image (same SHA as the fargate-etl task); wired in S3.8."
  type        = string
}

variable "ecr_etl_uri" {
  description = "ECR repository URI for the ppcrv/etl image (reused — the load-ref task runs an alternate entrypoint from the same image)."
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

variable "etl_bucket_name" {
  description = "ETL S3 bucket name — ref CSVs are read from s3://<bucket>/ref/"
  type        = string
}

variable "etl_bucket_arn" {
  description = "ETL S3 bucket ARN — scopes the task role's s3:GetObject grant to ref/*"
  type        = string
}

variable "ssm_pg_password_arn" {
  description = "SSM parameter ARN for the Aurora ppcrv_admin password (resolved into the PGPASSWORD secret)"
  type        = string
}

variable "kms_key_arn" {
  description = "KMS CMK ARN used for SSM SecureString decrypt + SSE-KMS bucket read"
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}