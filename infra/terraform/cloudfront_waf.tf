# Phase 2 hardening: CloudFront accepts traffic only from Cloudflare's edge network.
#
# Two IP sets are required because an AWS WAF IP set holds a single address family.
# The distribution has is_ipv6_enabled = true, so Cloudflare may reach it over either
# protocol; allowing only IPv4 would block IPv6 traffic and take the site down.
#
# Both lists MUST be kept in sync with cloudflare.com/ips-v4 and /ips-v6. A stale
# list blocks live traffic and looks like an outage with no deploy behind it.
# Scope CLOUDFRONT resources must live in us-east-1.

resource "aws_wafv2_ip_set" "cloudflare_v4" {
  provider           = aws.us-east-1
  name               = "${var.project}-${var.environment}-cloudflare-egress-v4"
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV4"

  # Fetched from https://www.cloudflare.com/ips-v4 on 2026-09-10 (15 prefixes).
  addresses = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22",
  ]

  tags = local.common_tags
}

resource "aws_wafv2_ip_set" "cloudflare_v6" {
  provider           = aws.us-east-1
  name               = "${var.project}-${var.environment}-cloudflare-egress-v6"
  scope              = "CLOUDFRONT"
  ip_address_version = "IPV6"

  # Fetched from https://www.cloudflare.com/ips-v6 on 2026-09-10 (7 prefixes).
  addresses = [
    "2400:cb00::/32",
    "2606:4700::/32",
    "2803:f800::/32",
    "2405:b500::/32",
    "2405:8100::/32",
    "2a06:98c0::/29",
    "2c0f:f248::/32",
  ]

  tags = local.common_tags
}

resource "aws_wafv2_web_acl" "cloudflare_only" {
  provider = aws.us-east-1
  name     = "${var.project}-${var.environment}-cloudflare-only"
  scope    = "CLOUDFRONT"

  # Anything that does not match the rule below gets a 403.
  default_action {
    block {}
  }

  rule {
    name     = "allow-cloudflare-egress"
    priority = 0

    action {
      allow {}
    }

    statement {
      or_statement {
        statement {
          ip_set_reference_statement {
            arn = aws_wafv2_ip_set.cloudflare_v4.arn
          }
        }
        statement {
          ip_set_reference_statement {
            arn = aws_wafv2_ip_set.cloudflare_v6.arn
          }
        }
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "allow-cloudflare-egress"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.project}-${var.environment}-cloudflare-only"
    sampled_requests_enabled   = true
  }

  tags = local.common_tags
}
