output "vpc_id" {
  value = aws_vpc.this.id
}

output "public_subnet_ids" {
  value = aws_subnet.public[*].id
}

output "private_subnet_ids" {
  value = aws_subnet.private[*].id
}

output "api_sg_id" {
  value = aws_security_group.api.id
}

output "web_sg_id" {
  value = aws_security_group.web.id
}

output "aurora_sg_id" {
  value = aws_security_group.aurora.id
}

output "redis_sg_id" {
  value = aws_security_group.redis.id
}

output "alb_sg_id" {
  value = aws_security_group.alb.id
}

output "reset_sg_id" {
  value = aws_security_group.reset.id
}

output "etl_sg_id" {
  description = "ECS ETL task security group id"
  value       = aws_security_group.etl.id
}

output "efs_sg_id" {
  description = "EFS mount target security group id (ingress 2049 from api/etl/lambda SGs)"
  value       = aws_security_group.efs.id
}

output "lambda_sg_id" {
  description = "ETL S3-trigger Lambda security group id"
  value       = aws_security_group.lambda.id
}