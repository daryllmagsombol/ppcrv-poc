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