output "alb_dns_name" {
  description = "Public DNS name of the ALB"
  value       = aws_lb.this.dns_name
}

output "target_group_arn" {
  description = "ARN of the API target group (port 3001)"
  value       = aws_lb_target_group.api.arn
}

output "web_target_group_arn" {
  description = "ARN of the web target group (port 3000)"
  value       = aws_lb_target_group.web.arn
}

output "alb_access_logs_bucket" {
  description = "S3 bucket receiving ALB access logs (for the deploy 5xx check)"
  value       = aws_s3_bucket.access_logs.bucket
}