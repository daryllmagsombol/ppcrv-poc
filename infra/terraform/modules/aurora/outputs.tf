output "cluster_endpoint" {
  description = "Aurora Serverless v2 cluster writer endpoint (private)"
  value       = aws_rds_cluster.this.endpoint
}

output "cluster_identifier" {
  description = "Aurora cluster identifier (for the reset task's RDS snapshot env var)"
  value       = aws_rds_cluster.this.cluster_identifier
}

output "cluster_port" {
  description = "Aurora cluster port"
  value       = aws_rds_cluster.this.port
}

output "db_name" {
  description = "Database name"
  value       = aws_rds_cluster.this.database_name
}

output "query_editor_secret_arn" {
  description = "Secrets Manager secret ARN for the RDS/Aurora Query Editor (Data API)"
  value       = aws_secretsmanager_secret.query_editor.arn
}