output "task_definition_arn" {
  description = "ETL Fargate task definition ARN (RunTask target)"
  value       = aws_ecs_task_definition.etl.arn
}

output "task_definition_family" {
  description = "ETL task definition family"
  value       = aws_ecs_task_definition.etl.family
}

output "log_group_name" {
  description = "CloudWatch log group name for the ETL task"
  value       = aws_cloudwatch_log_group.etl.name
}

output "exec_role_arn" {
  description = "ETL execution role ARN (ECR pull + SSM + logs)"
  value       = aws_iam_role.etl_exec.arn
}

output "task_role_arn" {
  description = "ETL task role ARN (S3 rw + KMS + SNS + EFS rw + logs)"
  value       = aws_iam_role.etl_task.arn
}