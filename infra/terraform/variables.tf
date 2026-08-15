variable "aws_profile" {
  description = "AWS CLI profile to use (must point at the PPCRV prod account). Refuses wrong-profile deploys."
  type        = string
  default     = "ppcrv-prod"
}

variable "region" {
  description = "AWS region for all Phase A resources"
  type        = string
  default     = "ap-southeast-1"
}

variable "project" {
  description = "Project prefix used in resource naming"
  type        = string
  default     = "ppcrv"
}

variable "environment" {
  description = "Environment name (Phase A is prod-only)"
  type        = string
  default     = "prod"
}

variable "image_tag" {
  description = "Git SHA tag of the API Docker image in ECR (bumped per deploy)"
  type        = string
  default     = "latest"
}

variable "web_image_tag" {
  description = "Git SHA tag of the web (Next.js) Docker image in ECR (bumped per UI deploy, set in terraform.tfvars)"
  type        = string
  default     = "latest"
}

variable "aurora_min_acu" {
  description = "Aurora Serverless v2 minimum ACU (0.5 keeps the cluster warm; avoids cold-start)"
  type        = number
  default     = 0.5
}

variable "aurora_max_acu" {
  description = "Aurora Serverless v2 maximum ACU"
  type        = number
  default     = 8
}

variable "redis_node_type" {
  description = "ElastiCache Redis node type (single node, Phase A MVP cost target)"
  type        = string
  default     = "cache.t3.small"
}

variable "api_desired_count" {
  description = "Desired number of Fargate API tasks (rolling deploy target)"
  type        = number
  default     = 2
}

variable "web_desired_count" {
  description = "Desired number of web Fargate tasks (1 is fine for MVP; min_healthy=0 allows rolling)"
  type        = number
  default     = 1
}

variable "allowed_cidr_blocks" {
  description = "Optional custom CIDR blocks allowed on the ALB (empty = 0.0.0.0/0 until custom domain in Phase A.2)"
  type        = list(string)
  default     = []
}

variable "default_admin_username" {
  description = "Default admin username seeded on first boot (password is random, stored in SSM)"
  type        = string
  default     = "admin"
}

variable "parquet_base_path" {
  description = "Container path the EFS Parquet volume is mounted at on the API task (and ETL task). Default matches the API's existing local default; S3.8 wires the EFS ids that activate the mount."
  type        = string
  default     = "/mnt/parquet"
}

variable "etl_image_tag" {
  description = "Git SHA tag of the ETL Docker image in ECR (bumped per ETL deploy). Placeholder default so root `terraform validate` stays green without tfvars; S3.8 sets the real value in terraform.tfvars."
  type        = string
  default     = "placeholder"
}

variable "alert_email" {
  description = "Optional operator email for the ETL DLQ-depth alarm SNS subscription. Empty string (default) → no email subscription and the alarm is a no-op publish (failures are still cached in the SQS DLQ). When set, AWS requires the operator to confirm the subscription via the emailed link before messages are delivered."
  type        = string
  default     = ""
}

variable "github_repo_full_name" {
  description = "GitHub '<org>/<repo>' the OIDC trust role is scoped to. Used by the Phase B.0 build+push GitHub Actions workflow to assume a short-lived ECR-push role via OIDC."
  type        = string
  default     = "novare-technologies/sqe-ppcrv-revamp"
}