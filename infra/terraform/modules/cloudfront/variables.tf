variable "project" {
  type        = string
  description = "Project name (used for resource naming and tagging)"
}

variable "environment" {
  type        = string
  description = "Environment name (e.g. dev, prod)"
}

variable "region" {
  type        = string
  description = "AWS region the ALB origin lives in"
}

variable "alb_dns_name" {
  type        = string
  description = "Public DNS name of the ALB used as the CloudFront origin (Path B: CF -> ALB over HTTP)"
}

variable "origin_verify_secret" {
  type        = string
  sensitive   = true
  description = "Secret value of the x-origin-verify custom header CloudFront sends to the ALB origin on every request"
}

variable "tags" {
  type    = map(string)
  default = {}
}