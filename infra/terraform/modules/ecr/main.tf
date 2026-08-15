locals {
  repos       = ["api", "etl", "web", "reset"]
  name_prefix = "${var.project}/${var.environment}"
}

resource "aws_ecr_repository" "this" {
  for_each = toset(local.repos)

  name                 = "${local.name_prefix}-${each.key}"
  image_tag_mutability = "MUTABLE"
  image_scanning_configuration {
    scan_on_push = true
  }

  tags = merge(var.tags, {
    Name = "${local.name_prefix}-${each.key}"
  })
}

resource "aws_ecr_lifecycle_policy" "this" {
  for_each = toset(local.repos)

  repository = aws_ecr_repository.this[each.key].name

  policy = jsonencode({
    rules = [
      {
        rulePriority = 1
        description  = "Keep last 10 tagged images"
        action = {
          type = "expire"
        }
        selection = {
          tagStatus     = "tagged"
          tagPrefixList = ["v", "sha-"]
          countType     = "imageCountMoreThan"
          countNumber   = 10
        }
      },
      {
        rulePriority = 2
        description  = "Expire untagged images after 7 days"
        action = {
          type = "expire"
        }
        selection = {
          tagStatus   = "untagged"
          countType   = "sinceImagePushed"
          countUnit   = "days"
          countNumber = 7
        }
      }
    ]
  })
}