terraform {
  backend "s3" {
    # Partial configuration — actual values are supplied at `terraform init`
    # via -backend-config flags (see scripts/init-backend.sh, which derives
    # the bucket name from the active AWS account). This keeps the stack
    # reusable across AWS accounts with zero committed hardcoding.
    key = "ppcrv/prod/terraform.tfstate"

    encrypt = true
  }
}