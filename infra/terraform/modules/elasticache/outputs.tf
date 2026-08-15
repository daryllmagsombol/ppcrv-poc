output "cache_node_address" {
  description = "Redis primary endpoint address (private)"
  value       = aws_elasticache_replication_group.this.primary_endpoint_address
}

output "cache_port" {
  description = "Redis port"
  value       = aws_elasticache_replication_group.this.port
}