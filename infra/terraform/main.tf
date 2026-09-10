# Main stack — module composition.
# Module dependency order: vpc -> secrets -> ecr -> aurora -> elasticache -> alb -> fargate-api -> fargate-web.

module "vpc" {
  source = "./modules/vpc"

  project     = var.project
  environment = var.environment
  region      = var.region
  cidr_block  = "10.0.0.0/16"

  tags = local.common_tags
}

module "secrets" {
  source = "./modules/secrets"

  project     = var.project
  environment = var.environment

  default_admin_username = var.default_admin_username

  tags = local.common_tags
}

module "ecr" {
  source = "./modules/ecr"

  project     = var.project
  environment = var.environment

  tags = local.common_tags
}

module "aurora" {
  source = "./modules/aurora"

  project     = var.project
  environment = var.environment

  vpc_id                 = module.vpc.vpc_id
  subnet_ids             = module.vpc.private_subnet_ids
  aurora_sg_id           = module.vpc.aurora_sg_id
  kms_key_arn            = module.secrets.kms_key_arn
  aurora_master_password = module.secrets.aurora_master_password
  aurora_min_acu         = var.aurora_min_acu
  aurora_max_acu         = var.aurora_max_acu

  depends_on = [module.vpc, module.secrets]

  tags = local.common_tags
}

module "elasticache" {
  source = "./modules/elasticache"

  project     = var.project
  environment = var.environment

  vpc_id      = module.vpc.vpc_id
  subnet_ids  = module.vpc.private_subnet_ids
  redis_sg_id = module.vpc.redis_sg_id
  node_type   = var.redis_node_type

  depends_on = [module.vpc]

  tags = local.common_tags
}

module "alb" {
  source = "./modules/alb"

  project     = var.project
  environment = var.environment

  vpc_id            = module.vpc.vpc_id
  public_subnet_ids = module.vpc.public_subnet_ids
  alb_sg_id         = module.vpc.alb_sg_id
  account_id        = local.account_id
  region            = var.region

  origin_verify_secret = module.secrets.origin_verify_secret

  depends_on = [module.vpc, module.secrets]

  tags = local.common_tags
}

module "fargate_api" {
  source = "./modules/fargate-api"

  project     = var.project
  environment = var.environment
  region      = var.region

  cluster_name  = "${var.project}-${var.environment}"
  desired_count = var.api_desired_count
  image_tag     = data.aws_ssm_parameter.api_image_tag.insecure_value
  ecr_api_uri   = module.ecr.repository_uris["api"]
  ecr_reset_uri = module.ecr.repository_uris["reset"]

  private_subnet_ids = module.vpc.private_subnet_ids
  api_sg_id          = module.vpc.api_sg_id

  alb_target_group_arn = module.alb.target_group_arn

  aurora_endpoint           = module.aurora.cluster_endpoint
  aurora_cluster_identifier = module.aurora.cluster_identifier
  redis_endpoint            = module.elasticache.cache_node_address

  # ETL dashboard (admin page). Lambda ARN is NOT taken from
  # module.etl_trigger (it depends_on this module → cycle); the name and a
  # deterministically-constructed ARN are passed in instead, which must stay
  # in sync with modules/etl-trigger local.fn_name.
  etl_bucket_name         = module.etl_storage.bucket_name
  etl_bucket_arn          = module.etl_storage.bucket_arn
  etl_trigger_lambda_name = "${var.project}-${var.environment}-etl-trigger"
  etl_trigger_lambda_arn  = "arn:aws:lambda:${var.region}:${local.account_id}:function/${var.project}-${var.environment}-etl-trigger"
  ecs_cluster_arn         = "arn:aws:ecs:${var.region}:${local.account_id}:cluster/${var.project}-${var.environment}"

  ssm_jwt_arn                = module.secrets.ssm_parameter_arns["jwt-secret"]
  ssm_pg_password_arn        = module.secrets.ssm_parameter_arns["pg-password"]
  ssm_default_admin_user_arn = module.secrets.ssm_parameter_arns["default-admin-user"]
  ssm_default_admin_pass_arn = module.secrets.ssm_parameter_arns["default-admin-password"]
  kms_key_arn                = module.secrets.kms_key_arn

  # S3.8 — EFS read-only Parquet mount (the module is byte-identical to pre-Slice-3
  # when these are ""); wiring the real ids here activates the api task def EFS
  # volume + read-only mountPoint + PARQUET_BASE_PATH env → rolling redeploy on apply.
  efs_file_system_id  = module.efs.fs_id
  efs_access_point_id = module.efs.access_point_id
  parquet_base_path   = var.parquet_base_path

  # Plan-time-known gate: module.efs.fs_id is apply-time-known, so gating the
  # EFS volume/mount/env on `var.efs_file_system_id != ""` would fail at plan
  # (count/dynamic can't evaluate an apply-time-unknown). var.enable_efs is a
  # literal bool from the root, so the gate evaluates cleanly at plan time.
  # Set true here at the call site to wire the API task def EFS read-only mount.
  enable_efs = true

  depends_on = [module.vpc, module.secrets, module.ecr, module.aurora, module.elasticache, module.alb, module.efs]

  tags = local.common_tags
}

module "cloudfront" {
  source = "./modules/cloudfront"

  project     = var.project
  environment = var.environment
  region      = var.region

  alb_dns_name = module.alb.alb_dns_name

  origin_verify_secret = module.secrets.origin_verify_secret

  aliases             = var.public_hostnames
  acm_certificate_arn = try(aws_acm_certificate.public[0].arn, "")
  web_acl_id          = aws_wafv2_web_acl.cloudflare_only.arn

  depends_on = [module.alb]

  tags = local.common_tags
}

module "fargate_web" {
  source = "./modules/fargate-web"

  project     = var.project
  environment = var.environment
  region      = var.region

  cluster_name  = module.fargate_api.ecs_cluster_name
  desired_count = var.web_desired_count
  web_image_tag = data.aws_ssm_parameter.web_image_tag.insecure_value
  ecr_web_uri   = module.ecr.repository_uris["web"]

  private_subnet_ids = module.vpc.private_subnet_ids
  web_sg_id          = module.vpc.web_sg_id

  web_target_group_arn = module.alb.web_target_group_arn

  depends_on = [module.vpc, module.ecr, module.alb, module.fargate_api]

  tags = local.common_tags
}

# ─────────────────────────────────────────────────────────────────────────────
# Slice 3 — ETL pipeline modules (S3.8 wiring).
# Dependency order: efs -> etl_storage -> etl_messaging -> fargate_etl
#                   -> etl_trigger -> load_ref_task.
# The secrets CMK key-policy fix (aws_kms_key_policy.secrets_sns_fanout) is
# applied here at root (not inside modules/secrets) to avoid a
# secrets→etl_messaging→secrets module cycle; it references
# module.etl_messaging.topic_arn directly.
# ─────────────────────────────────────────────────────────────────────────────

module "efs" {
  source = "./modules/efs"

  project            = var.project
  environment        = var.environment
  private_subnet_ids = module.vpc.private_subnet_ids
  efs_sg_id          = module.vpc.efs_sg_id
  kms_key_arn        = module.secrets.kms_key_arn
  posix_uid          = 1001
  posix_gid          = 1001

  depends_on = [module.vpc, module.secrets]

  tags = local.common_tags
}

module "etl_storage" {
  source = "./modules/etl-storage"

  project     = var.project
  environment = var.environment
  kms_key_id  = module.secrets.kms_key_arn

  # Presigned-upload CORS origins. The ETL dashboard PUTs the file straight from
  # the browser to S3, so this must list every origin the app is served from --
  # that hop never touches Cloudflare or CloudFront. Missing an origin fails the
  # preflight and the upload dies with "No 'Access-Control-Allow-Origin' header".
  # The CloudFront domain stays listed so uploads keep working from the AWS URL
  # until it is locked down.
  cors_allowed_origins = concat(
    ["https://${module.cloudfront.distribution_domain_name}"],
    [for h in var.public_hostnames : "https://${h}"],
  )

  depends_on = [module.secrets]

  tags = local.common_tags
}

module "etl_messaging" {
  source = "./modules/etl-messaging"

  project     = var.project
  environment = var.environment
  kms_key_arn = module.secrets.kms_key_arn
  alert_email = var.alert_email

  depends_on = [module.secrets]

  tags = local.common_tags
}

module "fargate_etl" {
  source = "./modules/fargate-etl"

  project     = var.project
  environment = var.environment
  region      = var.region

  cluster_name  = module.fargate_api.ecs_cluster_name
  etl_image_tag = data.aws_ssm_parameter.etl_image_tag.insecure_value
  ecr_etl_uri   = module.ecr.repository_uris["etl"]

  efs_file_system_id  = module.efs.fs_id
  efs_file_system_arn = module.efs.fs_arn
  efs_access_point_id = module.efs.access_point_id
  parquet_base_path   = var.parquet_base_path

  etl_bucket_name = module.etl_storage.bucket_name
  etl_bucket_arn  = module.etl_storage.bucket_arn

  redis_endpoint  = module.elasticache.cache_node_address
  aurora_endpoint = module.aurora.cluster_endpoint
  aurora_db_name  = module.aurora.db_name

  ssm_pg_password_arn = module.secrets.ssm_parameter_arns["pg-password"]
  kms_key_arn         = module.secrets.kms_key_arn
  sns_topic_arn       = module.etl_messaging.topic_arn

  depends_on = [
    module.vpc,
    module.secrets,
    module.ecr,
    module.aurora,
    module.elasticache,
    module.efs,
    module.etl_storage,
    module.etl_messaging,
  ]

  tags = local.common_tags
}

module "etl_trigger" {
  source = "./modules/etl-trigger"

  project     = var.project
  environment = var.environment

  lambda_subnet_ids = module.vpc.private_subnet_ids
  lambda_sg_id      = module.vpc.lambda_sg_id

  etl_bucket_id  = module.etl_storage.bucket_id
  etl_bucket_arn = module.etl_storage.bucket_arn

  redis_url = "redis://${module.elasticache.cache_node_address}:6379"

  ecs_cluster             = module.fargate_api.ecs_cluster_name
  ecs_task_definition_arn = module.fargate_etl.task_definition_arn
  ecs_subnets             = join(",", module.vpc.private_subnet_ids)
  ecs_sg                  = module.vpc.etl_sg_id
  sns_topic_arn           = module.etl_messaging.topic_arn
  kms_key_arn             = module.secrets.kms_key_arn
  etl_exec_role_arn       = module.fargate_etl.exec_role_arn
  etl_task_role_arn       = module.fargate_etl.task_role_arn
  ref_task_definition_arn = module.load_ref_task.task_definition_arn
  ref_exec_role_arn       = module.load_ref_task.exec_role_arn
  ref_task_role_arn       = module.load_ref_task.task_role_arn
  api_task_role_arn       = module.fargate_api.api_task_role_arn
  lambda_source_dir       = "${path.module}/../../apps/etl/lambda"

  depends_on = [
    module.vpc,
    module.secrets,
    module.etl_storage,
    module.fargate_etl,
    module.etl_messaging,
    module.elasticache,
    module.fargate_api,
    module.load_ref_task,
  ]

  tags = local.common_tags
}

module "load_ref_task" {
  source = "./modules/load-ref-task"

  project     = var.project
  environment = var.environment
  region      = var.region

  etl_image_tag = data.aws_ssm_parameter.etl_image_tag.insecure_value
  ecr_etl_uri   = module.ecr.repository_uris["etl"]

  aurora_endpoint = module.aurora.cluster_endpoint
  aurora_db_name  = module.aurora.db_name

  etl_bucket_name = module.etl_storage.bucket_name
  etl_bucket_arn  = module.etl_storage.bucket_arn

  ssm_pg_password_arn = module.secrets.ssm_parameter_arns["pg-password"]
  kms_key_arn         = module.secrets.kms_key_arn

  depends_on = [module.secrets, module.ecr, module.aurora, module.etl_storage]

  tags = local.common_tags
}

# ─────────────────────────────────────────────────────────────────────────────
# S3.4 CRITICAL carry-forward — SNS↔SQS encrypted fanout KMS key-policy fix.
#
# The secrets CMK (modules/secrets aws_kms_key.secrets) was created in Phase A
# with NO explicit policy → AWS attached the default account-root-wide key
# policy. Slice 3's SNS topic + SQS DLQ both use SSE-KMS with this CMK. The
# SNS→SQS fanout (topic → SQS DLQ subscription delivery) is performed by the
# `sns.amazonaws.com` SERVICE principal — not an IAM role — so IAM grants on
# publisher roles do NOT cover it. Without a key-policy statement granting
# sns.amazonaws.com kms:Decrypt + kms:GenerateDataKey* (scoped via
# aws:SourceArn to the topic), `terraform apply` succeeds but messages
# SILENTLY fail to deliver topic→DLQ — defeating the failure-caching design.
#
# This aws_kms_key_policy resource REPLACES the CMK's existing default key
# policy with an explicit 2-statement policy. Statement 1 (Enable IAM User
# Policies) preserves the Phase A default behaviour (root → kms:* → IAM
# delegation, so SSM decrypt / Aurora / EFS / ETL S3 SSE-KMS keep working).
# Statement 2 (Allow SNS Encrypted SQS Fanout) grants the sns service
# principal the decrypt/generate-data-key actions scoped to the SNS topic ARN
# via aws:SourceArn (confused-deputy hardening). Lives at root to avoid a
# secrets→etl_messaging→secrets module cycle.
# ─────────────────────────────────────────────────────────────────────────────

data "aws_iam_policy_document" "secrets_key_policy" {
  statement {
    sid       = "EnableIAMUserPolicies"
    effect    = "Allow"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:aws:iam::${local.account_id}:root"]
    }
  }

  statement {
    sid    = "AllowSNSEncryptedSQSFanout"
    effect = "Allow"
    actions = [
      "kms:Decrypt",
      "kms:GenerateDataKey",
      "kms:GenerateDataKeyPair",
      "kms:GenerateDataKeyWithoutPlaintext",
      "kms:GenerateDataKeyPairWithoutPlaintext",
    ]
    resources = ["*"]

    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [module.etl_messaging.topic_arn]
    }
  }
}

resource "aws_kms_key_policy" "secrets_sns_fanout" {
  key_id = module.secrets.kms_key_arn
  policy = data.aws_iam_policy_document.secrets_key_policy.json

  depends_on = [module.secrets, module.etl_messaging]
}

# ------------------------------------------------------------------
# Phase B.0 — GitHub Actions OIDC trust + scoped ECR push role.
# Lets the repo's GitHub Actions workflows assume a short-lived role
# (via OIDC, no long-lived keys) and push Docker images to ECR. Scoped to
# the ppcrv/prod-etl repo (add more targets at B.1). The gate secrets +
# manual-trigger path (Settings → Secrets → Actions → AWS_DEPLOY_ROLE_ARN)
# is in the operator runbook (docs/runbooks/etl-upload.md §11).
# ------------------------------------------------------------------
module "github_oidc_ecr_push" {
  source = "./modules/github-oidc-ecr-push"

  project     = var.project
  environment = var.environment

  github_repo_full_name = var.github_repo_full_name
  ecr_repo_arns = [
    module.ecr.repository_arns["etl"],
    module.ecr.repository_arns["api"],
    module.ecr.repository_arns["web"],
  ]

  depends_on = [module.ecr]

  tags = local.common_tags
}