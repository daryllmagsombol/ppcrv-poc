variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "private_subnet_ids" {
  description = "Private subnet ids — one EFS mount target is created per subnet (one per AZ)"
  type        = list(string)
}

variable "efs_sg_id" {
  description = "Security group id for the EFS mount targets (ingress 2049/TCP from API + ETL + Lambda SGs)"
  type        = string
}

variable "kms_key_arn" {
  description = "KMS CMK ARN used to encrypt the EFS file system (reuses the secrets CMK)"
  type        = string
}

variable "posix_uid" {
  description = "Posix uid shared by the API reader and ETL writer containers (EFS access point posix_user)"
  type        = number
  default     = 1001
}

variable "posix_gid" {
  description = "Posix gid shared by the API reader and ETL writer containers (EFS access point posix_user)"
  type        = number
  default     = 1001
}

variable "tags" {
  type    = map(string)
  default = {}
}