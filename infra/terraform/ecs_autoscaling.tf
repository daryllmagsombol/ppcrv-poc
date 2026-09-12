# ECS service auto scaling — added for the 2026-09 election window.
#
# Why: neither ECS service scaled before this; election-day capacity was whatever
# was set by hand. Aurora Serverless v2 already autoscales (2-8 ACU); compute did
# not, so a surge needed a human running `aws ecs update-service`.
#
# Safety property: min_capacity equals the hand-tuned election floor (api 6 /
# web 3). Autoscaling can therefore only ADD capacity above the known-good state
# — it can never scale below what was provisioned by hand, so the worst case is
# "it did not help", not "it made things worse".
#
# Scope note: target tracking reacts on a 1-3 minute CloudWatch loop, so it
# covers SUSTAINED elevated load. It does NOT rescue the synchronised publish
# burst (every SSE client refetches at once with no jitter, draining in
# 15-100s). That needs short-TTL edge caching of the public results endpoints.
#
# The matching `lifecycle { ignore_changes = [desired_count] }` on both services
# lives in modules/fargate-api and modules/fargate-web; without it each apply
# would reset the task count and fight the autoscaler.

# ── API ──────────────────────────────────────────────────────────────────────

resource "aws_appautoscaling_target" "api" {
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${module.fargate_api.ecs_cluster_name}/${module.fargate_api.service_name}"

  min_capacity = var.api_autoscale_min
  max_capacity = var.api_autoscale_max

  tags = local.common_tags
}

resource "aws_appautoscaling_policy" "api_cpu" {
  name               = "${var.project}-${var.environment}-api-cpu-target"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.api.service_namespace
  scalable_dimension = aws_appautoscaling_target.api.scalable_dimension
  resource_id        = aws_appautoscaling_target.api.resource_id

  target_tracking_scaling_policy_configuration {
    target_value = var.ecs_autoscale_cpu_target

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }

    scale_out_cooldown = 60
    scale_in_cooldown  = 300
  }
}

# ── Web ──────────────────────────────────────────────────────────────────────

resource "aws_appautoscaling_target" "web" {
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${module.fargate_api.ecs_cluster_name}/${module.fargate_web.service_name}"

  min_capacity = var.web_autoscale_min
  max_capacity = var.web_autoscale_max

  tags = local.common_tags
}

resource "aws_appautoscaling_policy" "web_cpu" {
  name               = "${var.project}-${var.environment}-web-cpu-target"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.web.service_namespace
  scalable_dimension = aws_appautoscaling_target.web.scalable_dimension
  resource_id        = aws_appautoscaling_target.web.resource_id

  target_tracking_scaling_policy_configuration {
    target_value = var.ecs_autoscale_cpu_target

    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }

    scale_out_cooldown = 60
    scale_in_cooldown  = 300
  }
}
