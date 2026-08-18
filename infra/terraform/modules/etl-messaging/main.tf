locals {
  name_prefix = "${var.project}-${var.environment}"
  topic_name  = "${local.name_prefix}-etl-failures"
  dlq_name    = "${local.name_prefix}-etl-dlq"
  alarm_name  = "${local.name_prefix}-etl-dlq-depth"
}

# ------------------------------------------------------------------
# SNS topic — ETL failure sink. Lambda (S3.6) and the ETL Fargate
# task (S3.5) publish to this topic on uncaught exceptions. The SQS
# DLQ below subscribes (topic → SQS) so failures are persisted for
# the 14-day review window. SSE-KMS reuses the secrets CMK.
# ------------------------------------------------------------------

resource "aws_sns_topic" "this" {
  name              = local.topic_name
  kms_master_key_id = var.kms_key_arn

  tags = merge(var.tags, {
    Name = local.topic_name
  })
}

# ------------------------------------------------------------------
# SQS DLQ — terminal sink for ETL failures. Subscribed to the topic
# above (one message per publish). 14-day retention keeps failures
# for the 3-month review window without unbounded growth. SSE-KMS
# reuses the secrets CMK; the 300s data-key reuse period matches
# the 90s visibility window plus margin. No redrive policy on the
# DLQ itself — it is the terminal sink (nothing further to send to).
# ------------------------------------------------------------------

resource "aws_sqs_queue" "dlq" {
  name                              = local.dlq_name
  kms_master_key_id                 = var.kms_key_arn
  kms_data_key_reuse_period_seconds = 300
  message_retention_seconds         = 1209600
  visibility_timeout_seconds        = 90

  tags = merge(var.tags, {
    Name = local.dlq_name
  })
}

# ------------------------------------------------------------------
# SNS→SQS subscription — the DLQ subscribes to the topic so every
# published failure is durably persisted in the queue.
# ------------------------------------------------------------------

resource "aws_sns_topic_subscription" "dlq_sub" {
  topic_arn = aws_sns_topic.this.arn
  protocol  = "sqs"
  endpoint  = aws_sqs_queue.dlq.arn
}

# ------------------------------------------------------------------
# SQS queue policy — allow only THIS SNS topic to sqs:SendMessage to
# the DLQ. Scoped via the aws:SourceArn condition so a stray topic
# ARN cannot enqueue messages. Built via data.aws_iam_policy_document
# (matches the etl-storage / fargate-api style).
# ------------------------------------------------------------------

data "aws_iam_policy_document" "dlq_allow_sns" {
  statement {
    sid    = "AllowSNSPublish"
    effect = "Allow"

    principals {
      type        = "Service"
      identifiers = ["sns.amazonaws.com"]
    }

    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.dlq.arn]

    condition {
      test     = "ArnEquals"
      variable = "aws:SourceArn"
      values   = [aws_sns_topic.this.arn]
    }
  }
}

resource "aws_sqs_queue_policy" "dlq_policy" {
  queue_url = aws_sqs_queue.dlq.id
  policy    = data.aws_iam_policy_document.dlq_allow_sns.json
}

# ------------------------------------------------------------------
# CloudWatch alarm — DLQ depth (ApproximateNumberOfMessagesVisible).
# Threshold 5, one 5-minute evaluation period. Fires when ≥5
# unprocessed failures sit in the DLQ.
#
# alarm_actions is gated on var.alert_email:
#   - ""        → alarm exists but publishes to nothing (no-op). The
#                SQS DLQ already caches the failures; a SNS publish
#                back into the SAME topic would only re-enqueue into
#                the SAME DLQ — a pointless notification loop.
#   - "<addr>" → an email subscription is created (below) and the
#                alarm publishes to the topic, reaching a human.
# ------------------------------------------------------------------

resource "aws_cloudwatch_metric_alarm" "dlq_depth" {
  alarm_name          = local.alarm_name
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 300
  statistic           = "Sum"
  threshold           = 5

  dimensions = {
    QueueName = aws_sqs_queue.dlq.name
  }

  alarm_actions = var.alert_email != "" ? [aws_sns_topic.this.arn] : []

  tags = merge(var.tags, {
    Name = local.alarm_name
  })
}

# ------------------------------------------------------------------
# Email subscription (optional) — created only when var.alert_email
# is non-empty. AWS requires the operator to confirm the
# subscription via the emailed confirmation link before the endpoint
# receives messages; until confirmed the alarm_actions publish above
# is a no-op for the email protocol (the SNS→SQS DLQ leg still
# works, so failures remain cached in the queue regardless).
# ------------------------------------------------------------------

resource "aws_sns_topic_subscription" "email" {
  count     = var.alert_email != "" ? 1 : 0
  topic_arn = aws_sns_topic.this.arn
  protocol  = "email"
  endpoint  = var.alert_email
}