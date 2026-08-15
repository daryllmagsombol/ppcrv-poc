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