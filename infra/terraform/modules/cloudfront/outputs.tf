output "distribution_id" {
  description = "ID of the CloudFront distribution"
  value       = aws_cloudfront_distribution.this.id
}

output "distribution_domain_name" {
  description = "CloudFront distribution domain name (default *.cloudfront.net cert)"
  value       = aws_cloudfront_distribution.this.domain_name
}