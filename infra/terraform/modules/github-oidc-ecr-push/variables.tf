variable "project" {
  type = string
}

variable "environment" {
  type = string
}

variable "github_repo_full_name" {
  description = "GitHub repo `<org>/<repo>` OIDC trust is scoped to (any workflow from this repo can assume the role during the dev window)."
  type        = string
  default     = "novare-technologies/sqe-ppcrv-revamp"
}

variable "github_deploy_environment" {
  description = "GitHub Environment name the deploy role's OIDC trust is scoped to (only workflows running in this protected environment can assume the deploy role)."
  type        = string
  default     = "prod"
}

variable "ecr_repo_arns" {
  description = "List of ECR repo ARNs GitHub Actions is allowed to push images to. Scoped rather than account-wide wildcards."
  type        = list(string)
}

variable "tags" {
  type    = map(string)
  default = {}
}