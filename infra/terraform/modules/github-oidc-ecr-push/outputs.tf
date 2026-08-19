output "role_arn" {
  description = "Role ARN to set as the GitHub repo secret AWS_DEPLOY_ROLE_ARN (used by aws-actions/configure-aws-credentials@v4 with role-to-assume)."
  value       = aws_iam_role.github_actions_push.arn
}

output "role_name" {
  value = aws_iam_role.github_actions_push.name
}

output "oidc_provider_arn" {
  value = aws_iam_openid_connect_provider.github.arn
}

output "deploy_role_arn" {
  description = "Deploy role ARN to set as the GitHub Environment secret AWS_APPLY_ROLE_ARN (runs terraform apply; gated by the protected environment)."
  value       = aws_iam_role.github_actions_deploy.arn
}

output "deploy_role_name" {
  description = "Deploy role name (ppcrv-prod-github-actions-deploy)."
  value       = aws_iam_role.github_actions_deploy.name
}