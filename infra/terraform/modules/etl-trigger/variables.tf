variable "project" {
  type        = string
  description = "Project short name (e.g. ppcrv); used as the resource naming root."
}

variable "environment" {
  type        = string
  description = "Environment short name (e.g. prod); used for the resource naming prefix (ppcrv-prod)."
}

variable "lambda_subnet_ids" {
  type        = list(string)
  description = "Private subnet ids the Lambda ENIs are attached in (VPC-attached for Redis reachability)."
}

variable "lambda_sg_id" {
  type        = string
  description = "ETL S3-trigger Lambda security group id (created in modules/vpc, S3.2)."
}

variable "etl_bucket_id" {
  type        = string
  description = "ETL S3 bucket name (Lambda env S3_BUCKET — S3-event code path kept as a dormant fallback)."
}

variable "etl_bucket_arn" {
  type        = string
  description = "ETL S3 bucket ARN; scopes the Lambda role's head_object check on uploads/*."
}

variable "redis_url" {
  type        = string
  description = "ElastiCache Redis URL constructed as redis://<endpoint>:6379 (NOT secret — endpoint is a TF output)."
}

variable "ecs_cluster" {
  type        = string
  description = "ECS cluster name the ETL task runs in (reuses fargate-api cluster)."
}

variable "ecs_task_definition_arn" {
  type        = string
  description = "ETL Fargate task definition ARN (S3.5 output) — the RunTask target."
}

variable "ecs_subnets" {
  type        = string
  description = "Comma-separated private subnet ids for the ETL task's awsvpc config (e.g. \"subnet-a,subnet-b\")."
}

variable "ecs_sg" {
  type        = string
  description = "ETL task security group id (etl_sg from modules/vpc)."
}

variable "sns_topic_arn" {
  type        = string
  description = "SNS topic ARN for best-effort trigger failure publish (etl-messaging S3.4)."
}

variable "kms_key_arn" {
  type        = string
  description = "KMS CMK ARN reused for SSE-KMS bucket head/get, SSE-KMS SNS publish, and Lambda env-var encryption at rest."
}

variable "etl_exec_role_arn" {
  type        = string
  description = "ETL execution role ARN (fargate-etl S3.5) — iam:PassRole target for RunTask."
}

variable "etl_task_role_arn" {
  type        = string
  description = "ETL task role ARN (fargate-etl S3.5) — iam:PassRole target for RunTask."
}

variable "ref_task_definition_arn" {
  description = "load-ref Fargate task definition ARN (manual ref_load RunTask target)"
  type        = string
}

variable "ref_exec_role_arn" {
  description = "load-ref execution role ARN (iam:PassRole target)"
  type        = string
}

variable "ref_task_role_arn" {
  description = "load-ref task role ARN (iam:PassRole target)"
  type        = string
}

variable "api_task_role_arn" {
  description = "API task role ARN — the principal allowed to invoke this Lambda for manual runs (aws_lambda_permission resource-based allow)"
  type        = string
}

variable "lambda_source_dir" {
  type        = string
  description = "Local path to the Lambda source dir (apps/etl/lambda/) — zipped by data.archive_file. Includes index.py + requirements.txt + the operator-populated vendor/ dir."
}

variable "tags" {
  type        = map(string)
  default     = {}
  description = "Common tags merged into every resource (project + environment + ManagedBy)."
}