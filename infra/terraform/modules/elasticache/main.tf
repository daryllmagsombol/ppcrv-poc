locals {
  name_prefix = "${var.project}-${var.environment}"
}

resource "aws_elasticache_subnet_group" "this" {
  name       = "${local.name_prefix}-redis-subnet-group"
  subnet_ids = var.subnet_ids

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-redis-subnet-group"
  })
}

# Single-node Redis via replication group (required for at_rest_encryption_enabled,
# which is not supported on aws_elasticache_cluster). num_node_groups=1 +
# replicas_per_node_group=0 gives the Phase A MVP single-node cost target.
resource "aws_elasticache_replication_group" "this" {
  replication_group_id       = "${local.name_prefix}-redis"
  description                = "PPCRV prod Redis (single node, Phase A MVP)"
  engine                     = "redis"
  engine_version             = "7.1"
  node_type                  = var.node_type
  num_node_groups            = 1
  replicas_per_node_group    = 0
  automatic_failover_enabled = false
  parameter_group_name       = "default.redis7"
  port                       = 6379

  subnet_group_name  = aws_elasticache_subnet_group.this.name
  security_group_ids = [var.redis_sg_id]

  at_rest_encryption_enabled = true
  transit_encryption_enabled = false

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-redis"
  })
}