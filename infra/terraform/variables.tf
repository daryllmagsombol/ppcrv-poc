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