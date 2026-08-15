output "alb_dns" {
  description = "Public DNS name of the ALB — the API entry point"
  value       = module.alb.alb_dns_name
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