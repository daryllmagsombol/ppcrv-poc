output "topic_arn" {
  description = "SNS topic ARN for ETL failures (ppcrv-prod-etl-failures). Lambda + ETL task publish here."
  value       = aws_sns_topic.this.arn
}

output "topic_name" {
  description = "SNS topic name (ppcrv-prod-etl-failures)."
  value       = aws_sns_topic.this.name
}

output "dlq_url" {
  description = "SQS DLQ URL (ppcrv-prod-etl-dlq) — the terminal failure sink."
  value       = aws_sqs_queue.dlq.id
}

output "dlq_arn" {
  description = "SQS DLQ ARN (ppcrv-prod-etl-dlq)."
  value       = aws_sqs_queue.dlq.arn
}

output "alarm_arn" {
  description = "CloudWatch alarm ARN for the DLQ-depth alarm (ppcrv-prod-etl-dlq-depth)."
  value       = aws_cloudwatch_metric_alarm.dlq_depth.arn
}

output "alarm_name" {
  description = "CloudWatch alarm name (ppcrv-prod-etl-dlq-depth)."
  value       = aws_cloudwatch_metric_alarm.dlq_depth.alarm_name
}