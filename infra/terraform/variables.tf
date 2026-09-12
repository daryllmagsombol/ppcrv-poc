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

variable "aurora_min_acu" {
  description = "Aurora Serverless v2 minimum ACU (floor). Set to 1 for the 2026-09 election window: measured DatabaseConnections is 0-1 because the public results path is served from Redis, not Postgres, so the floor only needs to cover auth, ER scanning and ETL. 2 ACU cost ~$7/day more for no measured benefit. Drop back to 0.5 after the election."
  type        = number
  default     = 1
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
  description = "Desired number of Fargate API tasks (rolling deploy target). Raised from 2 to 6 for the 2026-09 election window: /api/* is Cloudflare-bypassed, so all SSE connections and results bursts land on these tasks and there is no autoscaling. Revert to 2 afterwards."
  type        = number
  default     = 6
}

variable "web_desired_count" {
  description = "Desired number of web Fargate tasks. Raised from 1 to 3 for the 2026-09 election window (min_healthy=0 still allows rolling). Revert to 1 afterwards."
  type        = number
  default     = 3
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

variable "public_hostnames" {
  description = "Public hostnames served via Cloudflare. The first becomes the ACM certificate's primary domain, the rest become SANs; all are attached to CloudFront as alternate domain names. Empty keeps the default *.cloudfront.net certificate. NOTE: this default is what CI applies, because terraform.tfvars is gitignored; setting it there only would make the next master deploy destroy the certificate."
  type        = list(string)
  default     = ["results.ppcrv.org"]
}

# ─────────────────────────────────────────────────────────────────────────────
# ECS service auto scaling (2026-09 election window).
#
# Design intent: the autoscaling MINIMUM equals the hand-tuned election floor
# (api 6 / web 3), so autoscaling can only ever add capacity above the known-good
# state — a bad scale-in decision can never drop below what was provisioned by
# hand. Scale-out is fast (60s cooldown), scale-in deliberately slow (300s).
#
# NOTE: target tracking reacts on a 1-3 minute CloudWatch loop. It covers
# SUSTAINED elevated load. It does NOT rescue the synchronised publish burst
# (every SSE client refetches at once, with no jitter), which drains in
# 15-100s — that needs edge caching of the public results endpoints.
# ─────────────────────────────────────────────────────────────────────────────

variable "api_autoscale_min" {
  description = "Floor for API task autoscaling. Matches the hand-set election capacity so autoscaling can only scale up from it."
  type        = number
  default     = 6
}

variable "api_autoscale_max" {
  description = "Ceiling for API task autoscaling. 24 x (0.5 vCPU/1GB) is ~$0.74/hr at full stretch, affordable against remaining credits."
  type        = number
  default     = 24
}

variable "web_autoscale_min" {
  description = "Floor for web task autoscaling. Matches the hand-set election capacity."
  type        = number
  default     = 3
}

variable "web_autoscale_max" {
  description = "Ceiling for web task autoscaling. Web serves only the prerendered HTML document; it is rarely the bottleneck."
  type        = number
  default     = 12
}

variable "ecs_autoscale_cpu_target" {
  description = "Target average CPU utilisation (percent) for ECS target-tracking autoscaling. 50 leaves headroom for a burst to land before more tasks are running."
  type        = number
  default     = 50
}
