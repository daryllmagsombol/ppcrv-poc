output "task_definition_arn" {
  description = "load-ref Fargate task definition ARN (RunTask target)"
  value       = aws_ecs_task_definition.load_ref.arn
}

output "task_definition_family" {
  description = "load-ref task definition family"
  value       = aws_ecs_task_definition.load_ref.family
}

output "log_group_name" {
  description = "CloudWatch log group name for the load-ref task"
  value       = aws_cloudwatch_log_group.load_ref.name
}

output "exec_role_arn" {
  description = "load-ref execution role ARN (ECR pull + SSM + logs)"
  value       = aws_iam_role.exec.arn
}

output "task_role_arn" {
  description = "load-ref task role ARN (S3 Get on ref/* + KMS decrypt + logs)"
  value       = aws_iam_role.task.arn
}