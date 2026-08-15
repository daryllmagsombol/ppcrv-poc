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

variable "tags" {
  type    = map(string)
  default = {}
}