variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "region" {
  type = string
}

variable "cluster_name" {
  type = string
}

variable "desired_count" {
  type = number
}

variable "web_image_tag" {
  type = string
}

variable "ecr_web_uri" {
  type = string
}

variable "private_subnet_ids" {
  type = list(string)
}

variable "web_sg_id" {
  type = string
}

variable "web_target_group_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}