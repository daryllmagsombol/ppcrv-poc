output "bucket_id" {
  description = "ETL S3 bucket id (name)"
  value       = aws_s3_bucket.this.id
}

output "bucket_name" {
  description = "ETL S3 bucket name (ppcrv-etl-<acct>-<region>)"
  value       = aws_s3_bucket.this.bucket
}

output "bucket_arn" {
  description = "ETL S3 bucket ARN"
  value       = aws_s3_bucket.this.arn
}

output "athena_workgroup" {
  description = "Athena workgroup name (ppcrv-prod); result location s3://<bucket>/athena-results/"
  value       = aws_athena_workgroup.this.name
}

output "glue_database_name" {
  description = "Glue catalog database name (ppcrv) over s3://<bucket>/parquet/"
  value       = aws_glue_catalog_database.this.name
}

output "crawler_name" {
  description = "Glue crawler name (ppcrv-prod-parquet); schedule cron(0 1 * * ? *)"
  value       = aws_glue_crawler.this.name
}

output "crawler_role_arn" {
  description = "Glue crawler IAM role ARN (ppcrv-prod-etl-crawler)"
  value       = aws_iam_role.crawler.arn
}