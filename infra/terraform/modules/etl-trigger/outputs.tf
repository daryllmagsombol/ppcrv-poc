output "function_arn" {
  description = "ETL S3-trigger Lambda function ARN"
  value       = aws_lambda_function.this.arn
}

output "function_name" {
  description = "ETL S3-trigger Lambda function name (ppcrv-prod-etl-trigger)"
  value       = aws_lambda_function.this.function_name
}

output "lambda_role_arn" {
  description = "ETL S3-trigger Lambda execution role ARN"
  value       = aws_iam_role.this.arn
}