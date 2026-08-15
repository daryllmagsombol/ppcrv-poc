variable "aws_profile" {
  description = "AWS CLI profile to use (must point at the PPCRV prod account)"
  type        = string
  default     = "ppcrv-prod"
}

variable "region" {
  description = "AWS region for the state bootstrap resources"
  type        = string
  default     = "ap-southeast-1"
}