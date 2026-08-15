output "ssm_parameter_arns" {
  description = "Map of secret name -> SSM parameter ARN (for ECS task def secrets blocks)"
  value = {
    "jwt-secret"             = aws_ssm_parameter.jwt_secret.arn
    "aurora-master-password" = aws_ssm_parameter.aurora_master_password.arn
    "pg-password"            = aws_ssm_parameter.pg_password.arn
    "default-admin-user"     = aws_ssm_parameter.default_admin_user.arn
    "default-admin-password" = aws_ssm_parameter.default_admin_password.arn
  }
}

output "kms_key_arn" {
  description = "KMS CMK ARN used to encrypt SSM SecureStrings and Aurora storage"
  value       = aws_kms_key.secrets.arn
}

output "aurora_master_password" {
  description = "Aurora master password (sensitive). Equals /ppcrv/prod/pg-password so the API connects as ppcrv_admin."
  value       = random_password.aurora_master_password.result
  sensitive   = true
}

output "origin_verify_secret" {
  description = "Secret value of the x-origin-verify header CloudFront adds to every origin request; the ALB listener rules require it (sensitive)."
  value       = random_password.origin_verify.result
  sensitive   = true
}