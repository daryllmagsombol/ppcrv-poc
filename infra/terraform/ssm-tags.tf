# Image tags live in SSM Parameter Store (not terraform.tfvars) so the GitHub
# Actions deploy job can promote a new tag with `aws ssm put-parameter` and have
# `terraform apply` pick it up — no gitignored tfvars to hand-edit.
#
# These are read (data sources), not managed (resources), so a CI put-parameter
# never shows up as Terraform drift. Bootstrap once per account:
#   aws ssm put-parameter --name /ppcrv/prod/image-tag     --value "<sha>" --type String --overwrite
#   aws ssm put-parameter --name /ppcrv/prod/web-image-tag --value "<sha>" --type String --overwrite
#   aws ssm put-parameter --name /ppcrv/prod/etl-image-tag --value "<sha>" --type String --overwrite

# Note: `value` is marked Sensitive by the provider and would propagate into
# `container_definitions`, cascading phantom diffs across every task def and
# its IAM roles. These params are plain String (not SecureString), so read
# `insecure_value` to keep the values non-sensitive.

data "aws_ssm_parameter" "api_image_tag" {
  name = "/ppcrv/prod/image-tag"
}

data "aws_ssm_parameter" "web_image_tag" {
  name = "/ppcrv/prod/web-image-tag"
}

data "aws_ssm_parameter" "etl_image_tag" {
  name = "/ppcrv/prod/etl-image-tag"
}
