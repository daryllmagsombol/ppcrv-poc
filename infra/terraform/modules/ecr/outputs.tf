output "repository_uris" {
  description = "Map of repo name (api/etl/web/reset) -> ECR repository URL"
  value = {
    for k, r in aws_ecr_repository.this : k => r.repository_url
  }
}

output "repository_arns" {
  description = "Map of repo name (api/etl/web/reset) -> ECR repository ARN (for IAM scoping)."
  value = {
    for k, r in aws_ecr_repository.this : k => r.arn
  }
}