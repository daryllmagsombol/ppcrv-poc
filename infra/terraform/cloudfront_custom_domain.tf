# Public hostname served through Cloudflare.
#
# CloudFront routes by Host header and requires the TLS SNI to match it. Until the
# hostname is registered on the distribution as an alias, backed by a certificate
# that covers it, CloudFront answers every request for it with 403. Verified
# against the live distribution 2026-09-08.
#
# Certificates attached to CloudFront must live in us-east-1, whatever region the
# rest of the stack runs in.
#
# Rollout is two steps: this certificate is created first and validated via a DNS
# record added in Cloudflare. Only once it reports ISSUED are the aliases attached
# to the distribution. CloudFront rejects an alias whose certificate is not yet
# issued, which would fail the deploy.

resource "aws_acm_certificate" "public" {
  count    = length(var.public_hostnames) > 0 ? 1 : 0
  provider = aws.us-east-1

  domain_name               = var.public_hostnames[0]
  subject_alternative_names = slice(var.public_hostnames, 1, length(var.public_hostnames))
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }

  tags = local.common_tags
}

output "acm_certificate_arn" {
  description = "ACM certificate ARN for the public hostname(s); empty until public_hostnames is set"
  value       = try(aws_acm_certificate.public[0].arn, "")
}

output "acm_validation_records" {
  description = "DNS records the Cloudflare Admin must create to validate the certificate (add each as a DNS-only / grey-cloud CNAME)"
  value = try([
    for o in aws_acm_certificate.public[0].domain_validation_options : {
      name  = o.resource_record_name
      type  = o.resource_record_type
      value = o.resource_record_value
    }
  ], [])
}
