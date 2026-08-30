variable "project" {
  type        = string
  description = "Project short name (e.g. ppcrv); used for the Glue database name and as the resource naming root."
}

variable "environment" {
  type        = string
  description = "Environment short name (e.g. prod); used for the resource naming prefix (ppcrv-prod)."
}

variable "kms_key_id" {
  type        = string
  description = "KMS CMK key ARN reused for S3 SSE-KMS and the Glue crawler role's kms:Decrypt. Pass the secrets module's kms_key_arn output here to keep a single CMK."
}

variable "tags" {
  type        = map(string)
  default     = {}
  description = "Common tags merged into every resource (project + environment + ManagedBy)."
}

variable "cors_allowed_origins" {
  type        = list(string)
  description = "Origins allowed to PUT via presigned URLs (admin dashboard CSV uploads). Pass the web app origin(s), e.g. the CloudFront distribution domain — NOT '*'."
}