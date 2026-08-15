variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "default_admin_username" {
  description = "Default admin username (not secret; the password is random)"
  type        = string
  default     = "admin"
}

variable "tags" {
  type    = map(string)
  default = {}
}