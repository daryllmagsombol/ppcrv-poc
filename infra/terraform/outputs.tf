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

# ─── Slice 3 — ETL pipeline outputs ──────────────────────────────────────────

output "etl_bucket_name" {
  description = "ETL S3 bucket name — operator uploads (uploads/), ref CSVs (ref/), Parquet (parquet/), Athena results (athena-results/)"
  value       = module.etl_storage.bucket_name
}

output "etl_bucket_arn" {
  description = "ETL S3 bucket ARN"
  value       = module.etl_storage.bucket_arn
}

output "athena_workgroup" {
  description = "Athena workgroup name (ppcrv-prod); result location s3://<etl-bucket>/athena-results/"
  value       = module.etl_storage.athena_workgroup
}

output "glue_database_name" {
  description = "Glue catalog database name (ppcrv) over s3://<etl-bucket>/parquet/ — the crawler auto-discovers the table(s)"
  value       = module.etl_storage.glue_database_name
}

output "etl_task_definition_arn" {
  description = "ETL Fargate task definition ARN — the RunTask target invoked by the S3-trigger Lambda"
  value       = module.fargate_etl.task_definition_arn
}

output "load_ref_task_definition_arn" {
  description = "load-ref one-shot Fargate task definition ARN — run manually to refresh Aurora ref tables from s3://<etl-bucket>/ref/"
  value       = module.load_ref_task.task_definition_arn
}

output "etl_dlq_url" {
  description = "SQS DLQ URL (ppcrv-prod-etl-dlq) — terminal failure sink; depth alarm fires when ≥5 messages visible"
  value       = module.etl_messaging.dlq_url
}

output "etl_failure_topic_arn" {
  description = "SNS topic ARN for ETL failures (ppcrv-prod-etl-failures); Lambda + ETL task publish here, DLQ subscribes"
  value       = module.etl_messaging.topic_arn
}

output "lambda_trigger_name" {
  description = "ETL S3-trigger Lambda function name (ppcrv-prod-etl-trigger) — fires on s3:ObjectCreated uploads/*.csv"
  value       = module.etl_trigger.function_name
}

output "efs_file_system_id" {
  description = "EFS file system id — shared Parquet volume (RW on the ETL task, read-only on the API task)"
  value       = module.efs.fs_id
}

output "vpc_id" {
  description = "PPCRV prod VPC id"
  value       = module.vpc.vpc_id
}

output "etl_sg_id" {
  description = "Security group id for the ETL Fargate task (use in ecs run-task --network-configuration securityGroups)"
  value       = module.vpc.etl_sg_id
}

output "lambda_sg_id" {
  description = "Security group id for the ETL S3-trigger Lambda"
  value       = module.vpc.lambda_sg_id
}

output "private_subnet_ids_csv" {
  description = "Private subnet ids as a comma-separated string (for ecs run-task --network-configuration subnets). Use this instead of private_subnet_ids (a tuple) when the CLI needs a CSV string."
  value       = join(",", module.vpc.private_subnet_ids)
}

output "github_actions_push_role_arn" {
  description = "Role ARN to set as the GitHub repo secret AWS_DEPLOY_ROLE_ARN for aws-actions/configure-aws-credentials@v4 in build+push workflows."
  value       = module.github_oidc_ecr_push.role_arn
}

output "github_actions_deploy_role_arn" {
  description = "Deploy role ARN to set as the GitHub Environment secret AWS_APPLY_ROLE_ARN for the terraform apply deploy job (gated by the protected prod environment)."
  value       = module.github_oidc_ecr_push.deploy_role_arn
}