output "ecs_cluster_name" {
  value = aws_ecs_cluster.this.name
}

output "task_definition_arn" {
  value = aws_ecs_task_definition.api.arn
}

output "api_task_role_arn" {
  description = "API task role ARN (granted lambda:InvokeFunction by the etl-trigger module)"
  value       = aws_iam_role.api_task.arn
}

output "service_name" {
  value = aws_ecs_service.api.name
}

output "reset_task_definition_arn" {
  value = aws_ecs_task_definition.reset.arn
}

output "parquet_base_path" {
  description = "Container path the EFS Parquet volume is mounted at (re-exported for clarity)"
  value       = var.parquet_base_path
}