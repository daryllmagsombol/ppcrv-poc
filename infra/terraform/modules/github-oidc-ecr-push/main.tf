locals {
  name_prefix = "${var.project}-${var.environment}"
}

data "aws_caller_identity" "current" {}

# GitHub OIDC provider — one per account. AWS no longer validates the
# thumbprint_list at OIDC token exchange for token.actions.githubusercontent.com
# (the cert chain is verified at runtime), so an empty thumbprint_list is
# sufficient. Coexists idempotently if the provider already exists (the
# account is single-tenant, so a duplicate create will error — guard before
# apply if any OIDC provider already references github).
data "aws_iam_policy_document" "oidc_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    # Allow any workflow in the repo (any branch) to assume the role during
    # the 3-month prod dev window. Tighten to :ref:refs/heads/master only at
    # release hand-off (the original Phase B.0 plan's strict scope).
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repo_full_name}:*"]
    }
    # GitHub's aud claim is always one of these; include both for compat.
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com", "https://github.com/${var.github_repo_full_name}"]
    }
  }
}

resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = [] # AWS verifies the GitHub OIDC cert chain at runtime
  tags            = merge(var.tags, { Name = "${local.name_prefix}-github-oidc" })
}

# IAM role GitHub Actions assumes via OIDC (no long-lived keys).
resource "aws_iam_role" "github_actions_push" {
  name               = "${local.name_prefix}-github-actions-push"
  assume_role_policy = data.aws_iam_policy_document.oidc_assume.json
  tags               = merge(var.tags, { Name = "${local.name_prefix}-github-actions-push" })
}

# Inline least-priv policy — ECR push only. (AmazonEC2ContainerRegistryPowerUser
# equivalent but scoped to specific repo ARNs rather than account-wide.)
data "aws_iam_policy_document" "ecr_push" {
  statement {
    sid    = "ECRLogin"
    effect = "Allow"
    actions = [
      "ecr:GetAuthorizationToken",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "ECRPush"
    effect = "Allow"
    actions = [
      "ecr:PutImage",
      "ecr:InitiateLayerUpload",
      "ecr:UploadLayerPart",
      "ecr:CompleteLayerUpload",
      "ecr:BatchCheckLayerAvailability",
      "ecr:GetDownloadUrlForLayer",
      "ecr:BatchGetImage",
      "ecr:DescribeImages",
      "ecr:DescribeRepositories",
      "ecr:ListTagsForResource",
    ]
    resources = [for repo in var.ecr_repo_arns : repo]
  }
}

resource "aws_iam_role_policy" "ecr_push" {
  name   = "ecr-push"
  role   = aws_iam_role.github_actions_push.id
  policy = data.aws_iam_policy_document.ecr_push.json
}

# ------------------------------------------------------------------
# Deploy role — assumes via OIDC ONLY from the protected GitHub Environment
# (github_deploy_environment, e.g. "prod"), which has required reviewers.
# Runs `terraform apply` on merge to master, so it needs broad write access
# across the whole stack (ECS, ALB, VPC, RDS, ElastiCache, EFS, S3, IAM, KMS,
# Lambda, Glue, SNS/SQS, CloudFront, SSM). AdministratorAccess is accepted
# rather than a brittle least-privilege policy; the mitigation is the strict
# Environment approval gate + master branch protection, NOT IAM scoping.
# ------------------------------------------------------------------
data "aws_iam_policy_document" "deploy_assume" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }
    # Tightened vs the push role: only workflows running inside the protected
    # GitHub Environment can assume (sub claim carries :environment:<name>).
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repo_full_name}:environment:${var.github_deploy_environment}"]
    }
    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com", "https://github.com/${var.github_repo_full_name}"]
    }
  }
}

resource "aws_iam_role" "github_actions_deploy" {
  name               = "${local.name_prefix}-github-actions-deploy"
  assume_role_policy = data.aws_iam_policy_document.deploy_assume.json
  tags               = merge(var.tags, { Name = "${local.name_prefix}-github-actions-deploy" })
}

resource "aws_iam_role_policy_attachment" "github_actions_deploy_admin" {
  role       = aws_iam_role.github_actions_deploy.name
  policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}