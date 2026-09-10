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

variable "aliases" {
  type        = list(string)
  default     = []
  description = "Alternate domain names on the distribution. acm_certificate_arn must cover every entry."
}

variable "acm_certificate_arn" {
  type        = string
  default     = ""
  description = "ACM certificate ARN (us-east-1) covering the aliases. Empty = default *.cloudfront.net certificate."
}

variable "web_acl_id" {
  type        = string
  default     = ""
  description = "WAFv2 Web ACL ARN (scope CLOUDFRONT) attached to the distribution. Empty = no WAF."
}
