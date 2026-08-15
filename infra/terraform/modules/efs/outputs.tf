output "fs_id" {
  description = "EFS file system id"
  value       = aws_efs_file_system.this.id
}

output "fs_arn" {
  description = "EFS file system ARN"
  value       = aws_efs_file_system.this.arn
}

output "access_point_id" {
  description = "EFS access point id for the /parquet root"
  value       = aws_efs_access_point.parquet.id
}

output "access_point_arn" {
  description = "EFS access point ARN"
  value       = aws_efs_access_point.parquet.arn
}

output "dns_name" {
  description = "EFS file system DNS name (regional)"
  value       = aws_efs_file_system.this.dns_name
}