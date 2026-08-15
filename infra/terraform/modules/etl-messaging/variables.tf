variable "project" {
  type        = string
  description = "Project short name (e.g. ppcrv); used as the resource naming root."
}

variable "environment" {
  type        = string
  description = "Environment short name (e.g. prod); used for the resource naming prefix (ppcrv-prod)."
}

variable "kms_key_arn" {
  type        = string
  description = "KMS CMK ARN reused for SNS + SQS SSE-KMS. Pass the secrets module's kms_key_arn output here to keep a single CMK."
}

variable "alert_email" {
  type        = string
  default     = ""
  description = "Optional operator email for the DLQ-depth alarm + topic email subscription. Empty string (default) → no email subscription and the alarm is a no-op publish (failures are still cached in the SQS DLQ). When set, AWS requires the operator to confirm the subscription via the emailed link before messages are delivered."
}

variable "tags" {
  type        = map(string)
  default     = {}
  description = "Common tags merged into every resource (project + environment + ManagedBy)."
}