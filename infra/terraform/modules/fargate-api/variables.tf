variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "region" {
  type = string
}

variable "cluster_name" {
  type = string
}

variable "desired_count" {
  type = number
}

variable "image_tag" {
  type = string
}

variable "ecr_api_uri" {
  type = string
}

variable "ecr_reset_uri" {
  type = string
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "api_sg_id" {
  type = string
}

variable "alb_target_group_arn" {
  type = string
}

variable "aurora_endpoint" {
  type = string
}

variable "aurora_cluster_identifier" {
  description = "Aurora cluster identifier — injected into the reset task env so it can create a pre-purge RDS snapshot"
  type        = string
}

variable "redis_endpoint" {
  type = string
}

variable "ssm_jwt_arn" {
  type = string
}

variable "ssm_pg_password_arn" {
  type = string
}

variable "ssm_default_admin_user_arn" {
  type = string
}

variable "ssm_default_admin_pass_arn" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "enable_efs" {
  description = "Set true at the root call site to activate the read-only EFS Parquet volume mount + PARQUET_BASE_PATH env on the API task def. Must be a plan-time-known bool (not derived from an apply-time module output) so count/dynamic gates evaluate at plan time. Defaults false so the module standalone-validates with the API task def byte-identical to its pre-Slice-3 shape."
  type        = bool
  default     = false
}

variable "efs_file_system_id" {
  description = "EFS file system id for the read-only Parquet volume mount. Used only when var.enable_efs = true. Empty string default keeps the module standalone-valid without wiring."
  type        = string
  default     = ""
}

variable "efs_access_point_id" {
  description = "EFS access point id for the Parquet mount. Empty string disables EFS."
  type        = string
  default     = ""
}

variable "parquet_base_path" {
  description = "Container path the EFS Parquet volume is mounted at, exposed to the API as PARQUET_BASE_PATH. Default matches the API's existing local default."
  type        = string
  default     = "/mnt/parquet"
}

variable "etl_bucket_name" {
  description = "ETL S3 bucket name (presigned upload target)"
  type        = string
}

variable "etl_bucket_arn" {
  description = "ETL S3 bucket ARN (presign PutObject policy scope)"
  type        = string
}

variable "etl_trigger_lambda_name" {
  description = "etl-trigger Lambda function name (API env ETL_TRIGGER_LAMBDA_NAME)"
  type        = string
}

variable "etl_trigger_lambda_arn" {
  description = "etl-trigger Lambda ARN (lambda:InvokeFunction scope)"
  type        = string
}

variable "ecs_cluster_arn" {
  description = "ECS cluster ARN (ecs:DescribeTasks scope)"
  type        = string
}

variable "tags" {
  type    = map(string)
  default = {}
}