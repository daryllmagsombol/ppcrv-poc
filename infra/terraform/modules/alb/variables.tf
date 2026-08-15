variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "public_subnet_ids" {
  type = list(string)
}

variable "alb_sg_id" {
  type = string
}

variable "account_id" {
  type        = string
  description = "AWS account ID owning the ALB (used in the access-log S3 bucket policy resource path)"
}

variable "region" {
  type        = string
  description = "AWS region of the ALB (access-log bucket must be co-located)"
}

variable "origin_verify_secret" {
  type        = string
  sensitive   = true
  description = "Secret value of the x-origin-verify header; the ALB listener rules require it to forward, else the listener returns a 403 fixed response"
}

variable "tags" {
  type    = map(string)
  default = {}
}