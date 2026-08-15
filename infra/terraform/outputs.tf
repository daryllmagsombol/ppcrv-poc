output "alb_dns" {
  description = "Public DNS name of the ALB — the CloudFront origin. Direct access is rejected (403) by the ALB listener's default_action unless the x-origin-verify header is present; use cloudfront_domain for the public HTTPS entry"
  value       = module.alb.alb_dns_name
}

output "cloudfront_domain" {
  description = "CloudFront distribution domain — the public HTTPS entry point (default *.cloudfront.net cert; Slice 2 upgrades to custom domain)"
  value       = module.cloudfront.distribution_domain_name
}

output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID"
  value       = module.cloudfront.distribution_id
}

output "alb_access_logs_bucket" {
  description = "S3 bucket receiving ALB access logs (for the Section C deploy 5xx check)"
  value       = module.alb.alb_access_logs_bucket
}

output "ecr_api_uri" {
  description = "ECR repository URI for the API image"
  value       = module.ecr.repository_uris["api"]
}

output "ecr_reset_uri" {
  description = "ECR repository URI for the reset task image"
  value       = module.ecr.repository_uris["reset"]
}

output "ecr_web_uri" {
  description = "ECR repository URI for the web (Next.js) image"
  value       = module.ecr.repository_uris["web"]
}

output "web_service_name" {
  description = "ECS service name of the web Fargate service"
  value       = module.fargate_web.service_name
}

output "web_target_group_arn" {
  description = "ARN of the web target group (port 3000) — /* default route"
  value       = module.alb.web_target_group_arn
}

output "aurora_endpoint" {
  description = "Aurora Serverless v2 cluster writer endpoint (private)"
  value       = module.aurora.cluster_endpoint
}

output "aurora_query_editor_secret_arn" {
  description = "Secrets Manager secret ARN for the RDS/Aurora Query Editor (Data API) — console SQL against the private cluster"
  value       = module.aurora.query_editor_secret_arn
}

output "redis_primary_endpoint" {
  description = "ElastiCache Redis primary endpoint (private)"
  value       = module.elasticache.cache_node_address
}

output "ecs_cluster_name" {
  description = "ECS cluster hosting the API Fargate service"
  value       = module.fargate_api.ecs_cluster_name
}

output "reset_task_arn" {
  description = "ECS task definition ARN for the pre-go-live reset task"
  value       = module.fargate_api.reset_task_definition_arn
}

output "private_subnet_ids" {
  description = "Private subnet IDs (for the reset task's awsvpc network config — see RESET-RUNBOOK.md)"
  value       = module.vpc.private_subnet_ids
}

output "reset_sg_id" {
  description = "Reset task security group ID (for the reset task's awsvpc network config — see RESET-RUNBOOK.md)"
  value       = module.vpc.reset_sg_id
}