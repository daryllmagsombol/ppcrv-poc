variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "aurora_sg_id" {
  type = string
}

variable "kms_key_arn" {
  type = string
}

variable "aurora_master_password" {
  description = "Master password for the Aurora cluster (owner: secrets module). Equals /ppcrv/prod/pg-password so the API connects as ppcrv_admin."
  type        = string
  sensitive   = true
}

variable "aurora_min_acu" {
  type = number
}

variable "aurora_max_acu" {
  type = number
}

variable "tags" {
  type    = map(string)
  default = {}
}