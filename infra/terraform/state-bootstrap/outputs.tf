output "state_bucket_name" {
  description = "Name of the S3 bucket storing Terraform remote state (substitute into the main stack backend.tf)"
  value       = aws_s3_bucket.tfstate.bucket
}

output "lock_table_name" {
  description = "Name of the DynamoDB table used for Terraform state locking (substitute into the main stack backend.tf)"
  value       = aws_dynamodb_table.tfstate_lock.name
}

output "state_bucket_region" {
  description = "Region of the state bucket"
  value       = data.aws_region.current.name
}