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
  image_tag     = var.image_tag
  ecr_api_uri   = module.ecr.repository_uris["api"]
  ecr_reset_uri = module.ecr.repository_uris["reset"]

  private_subnet_ids = module.vpc.private_subnet_ids
  api_sg_id          = module.vpc.api_sg_id

  alb_target_group_arn = module.alb.target_group_arn

  aurora_endpoint           = module.aurora.cluster_endpoint
  aurora_cluster_identifier = module.aurora.cluster_identifier
  redis_endpoint            = module.elasticache.cache_node_address

  ssm_jwt_arn                = module.secrets.ssm_parameter_arns["jwt-secret"]
  ssm_pg_password_arn        = module.secrets.ssm_parameter_arns["pg-password"]
  ssm_default_admin_user_arn = module.secrets.ssm_parameter_arns["default-admin-user"]
  ssm_default_admin_pass_arn = module.secrets.ssm_parameter_arns["default-admin-password"]
  kms_key_arn                = module.secrets.kms_key_arn

  depends_on = [module.vpc, module.secrets, module.ecr, module.aurora, module.elasticache, module.alb]

  tags = local.common_tags
}

module "cloudfront" {
  source = "./modules/cloudfront"

  project     = var.project
  environment = var.environment
  region      = var.region

  alb_dns_name = module.alb.alb_dns_name

  origin_verify_secret = module.secrets.origin_verify_secret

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
  web_image_tag = var.web_image_tag
  ecr_web_uri   = module.ecr.repository_uris["web"]

  private_subnet_ids = module.vpc.private_subnet_ids
  web_sg_id          = module.vpc.web_sg_id

  web_target_group_arn = module.alb.web_target_group_arn

  depends_on = [module.vpc, module.ecr, module.alb, module.fargate_api]

  tags = local.common_tags
}