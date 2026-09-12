locals {
  name_prefix = "${var.project}-${var.environment}"
}

data "aws_iam_policy_document" "ecs_tasks_assume" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "web_exec" {
  name               = "${local.name_prefix}-web-exec"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

resource "aws_iam_role_policy_attachment" "web_exec" {
  role       = aws_iam_role.web_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role" "web_task" {
  name               = "${local.name_prefix}-web-task"
  assume_role_policy = data.aws_iam_policy_document.ecs_tasks_assume.json
}

data "aws_iam_policy_document" "web_task_logs" {
  statement {
    sid    = "CloudWatchLogs"
    effect = "Allow"
    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
    ]
    resources = ["${aws_cloudwatch_log_group.web.arn}:*"]
  }
}

resource "aws_iam_role_policy" "web_task_logs" {
  name   = "logs"
  role   = aws_iam_role.web_task.id
  policy = data.aws_iam_policy_document.web_task_logs.json
}

resource "aws_cloudwatch_log_group" "web" {
  name              = "/ecs/${local.name_prefix}-web"
  retention_in_days = 14

  tags = var.tags
}

resource "aws_ecs_task_definition" "web" {
  family                   = "${local.name_prefix}-web"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = "512"
  memory                   = "1024"
  execution_role_arn       = aws_iam_role.web_exec.arn
  task_role_arn            = aws_iam_role.web_task.arn

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = "X86_64"
  }

  container_definitions = jsonencode([
    {
      name      = "web"
      image     = "${var.ecr_web_uri}:${var.web_image_tag}"
      essential = true

      portMappings = [
        { containerPort = 3000, protocol = "tcp" }
      ]

      # HOSTNAME must be 0.0.0.0. Next.js standalone `server.js` binds to
      # process.env.HOSTNAME, and Docker/ECS sets HOSTNAME to the container
      # hostname (e.g. ip-10-0-3-108.ap-southeast-1.compute.internal). Next.js
      # then binds only to the task ENI IP, so the ALB (which probes that IP)
      # sees a healthy target while the ECS container health check — which
      # probes 127.0.0.1:3000 — gets connection refused and ECS kills and
      # replaces every web task roughly every 3 minutes. Pinning 0.0.0.0 makes
      # it listen on all interfaces so both probes succeed.
      environment = [
        { name = "NODE_ENV", value = "production" },
        { name = "PORT", value = "3000" },
        { name = "HOSTNAME", value = "0.0.0.0" },
      ]

      logConfiguration = {
        logDriver = "awslogs"
        options = {
          "awslogs-group"         = aws_cloudwatch_log_group.web.name
          "awslogs-region"        = var.region
          "awslogs-stream-prefix" = "web"
        }
      }

      healthCheck = {
        command     = ["CMD-SHELL", "node -e \"require('http').get({host:'127.0.0.1',port:3000,path:'/login'},r=>{r.resume();process.exit(r.statusCode===200?0:1)}).on('error',()=>process.exit(1))\" || exit 1"]
        interval    = 30
        timeout     = 5
        retries     = 3
        startPeriod = 60
      }
    }
  ])

  tags = var.tags
}

resource "aws_ecs_service" "web" {
  name                              = "${local.name_prefix}-web"
  cluster                           = var.cluster_name
  task_definition                   = aws_ecs_task_definition.web.arn
  desired_count                     = var.desired_count
  launch_type                       = "FARGATE"
  health_check_grace_period_seconds = 120
  enable_execute_command            = false
  deployment_maximum_percent        = 200

  # 100 (not 0) so a rolling web deploy can never reduce serving capacity: with
  # maximum_percent = 200 ECS starts a full replacement set and only drains the
  # old tasks once the new ones report healthy. Raised for the 2026-09 election
  # window. It also makes a bad deploy fail safe — if new tasks never turn
  # healthy the deployment stalls with the old tasks still serving, instead of
  # draining the service to zero as minimum_healthy_percent = 0 permitted.
  deployment_minimum_healthy_percent = 100

  network_configuration {
    subnets          = var.private_subnet_ids
    security_groups  = [var.web_sg_id]
    assign_public_ip = false
  }

  load_balancer {
    target_group_arn = var.web_target_group_arn
    container_name   = "web"
    container_port   = 3000
  }

  tags = var.tags

  depends_on = [aws_ecs_task_definition.web]

  # desired_count is owned by Application Auto Scaling (see ecs_autoscaling.tf at
  # the root). Without this, every `terraform apply` would reset the task count to
  # var.*_desired_count and fight the autoscaler mid-event.
  lifecycle {
    ignore_changes = [desired_count]
  }
}
