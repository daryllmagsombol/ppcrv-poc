# PPCRV Cloudflare Runbook

Single source of truth for putting Cloudflare in front of the PPCRV app and making it the only
way in. Self-contained: everything needed is in this file.

**End state:** the public reaches the app only at `https://results.ppcrv.org`. CloudFront stays
the AWS entry point but accepts traffic only from Cloudflare.

---

## Contents

- [Reference values](#reference-values)
- [Who does what](#who-does-what)
- [Why an AWS change is unavoidable](#why-an-aws-change-is-unavoidable)
- [Phase 1: put Cloudflare in front (Steps 1 to 11)](#phase-1-put-cloudflare-in-front)
- [Before election day (2026-09-14)](#before-election-day-2026-09-14)
- [Phase 2: lock CloudFront to Cloudflare (Steps 12 to 15)](#phase-2-lock-cloudfront-to-cloudflare) *(deferred)*
- [Open follow-ups](#open-follow-ups)
- [Rollback](#rollback)
- [Troubleshooting](#troubleshooting)
- [Appendix A: Cloudflare settings reference](#appendix-a-cloudflare-settings-reference)
- [Appendix B: expected Terraform drift](#appendix-b-expected-terraform-drift)
- [Appendix C: how the design was verified](#appendix-c-how-the-design-was-verified)

---

## Reference values

| Item | Value |
|---|---|
| Public hostname (target) | `results.ppcrv.org` |
| Current AWS URL | `https://dw0jiye9e8sr0.cloudfront.net` |
| CloudFront distribution | `EBLV7V0ZZIZ1` |
| AWS account / profile | `023894313831` / `ppcrv-prod` |
| App region | `ap-southeast-1` |
| Certificate region | `us-east-1` (CloudFront requirement) |
| Cloudflare zone | `ppcrv.org`, Free plan, already active |
| Git default branch | `master` |

**The apex `ppcrv.org` is not available.** It has an `A` record to `45.40.151.124` serving the
existing cPanel-hosted website, alongside `mail.ppcrv.org` and `cpanel.ppcrv.org`. The app goes on
the `results` subdomain. Every record added here is a new subdomain; none of the 25 existing
records change.

---

## Who does what

| Role | Access | Owns |
|---|---|---|
| **Application Lead** (you) | GitHub, AWS `ppcrv-prod`, Terraform | Every step except 4 |
| **Cloudflare Admin** | Cloudflare dashboard only | **Step 4 only** |

**The Cloudflare Admin is involved exactly once.** Step 4 hands them both DNS records and all
settings in a single package; they apply it in one sitting and are done. Everything before and
after is yours, including all verification.

One ordering constraint is unavoidable: the certificate validation record's values are generated
by AWS when the certificate is created, so Step 1 has to happen before Step 4 can be sent. That is
why Step 4 sits in the middle rather than at the start.

---

## Why an AWS change is unavoidable

The Cloudflare Admin asked to drop the Worker and point DNS straight at CloudFront. That is the
better design, but it cannot be done from Cloudflare alone.

CloudFront routes by `Host` header and requires the TLS SNI to match it. Tested against the live
distribution on 2026-09-08:

| SNI | Host | Result |
|---|---|---|
| `dw0jiye9e8sr0.cloudfront.net` | `dw0jiye9e8sr0.cloudfront.net` | `200` |
| `dw0jiye9e8sr0.cloudfront.net` | any unregistered hostname | `403`, `x-cache: Error from cloudfront` |
| unregistered hostname | `dw0jiye9e8sr0.cloudfront.net` | `421 Misdirected Request` |

A proxied Cloudflare record sends `Host: results.ppcrv.org`. Until that hostname is registered on
the distribution as an alternate domain name, backed by a certificate covering it, **every visitor
gets a 403**. Registering it needs an ACM certificate, which is why AWS work comes first.

**What dropping the Worker buys:** no $5/month Workers plan, no 100k requests/day free-tier
ceiling, no per-request billing at election volume (up to 50M requests over the two-day window),
one less moving part, lower latency.

---

# Phase 1: put Cloudflare in front

Two Terraform merges, because CloudFront rejects an alias whose certificate is not yet issued. A
single merge carrying both would fail the deploy.

> **How deploys work here.** All three `build-and-push-*` workflows run
> `terraform apply -auto-approve` in their `deploy` job on every push to `master`, gated by the
> protected `prod` environment. So a web-only or api-only change also applies Terraform, not just
> an infra change.
>
> They differ only in what *triggers* them: `build-and-push-etl` is the one watching
> `infra/terraform/**`, so a Terraform-only change runs that pipeline. `web` watches `apps/web/**`
> and `api` watches `apps/api/**`, plus the shared root files.
>
> Set values as the committed `default` in `variables.tf`, **never** in `terraform.tfvars`.
> `.gitignore` excludes tfvars and CI runs without it, so a tfvars-only value reads as empty in CI
> and the next deploy would destroy what you just built. Every variable in this project follows
> that convention.

---

## Step 1: Create PR 1 (the certificate)

Create `infra/terraform/cloudfront_custom_domain.tf`:

```hcl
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
```

Append to `infra/terraform/variables.tf`:

```hcl
variable "public_hostnames" {
  description = "Public hostnames served via Cloudflare. The first becomes the ACM certificate's primary domain, the rest become SANs; all are attached to CloudFront as alternate domain names. Empty keeps the default *.cloudfront.net certificate. NOTE: this default is what CI applies, because terraform.tfvars is gitignored; setting it there only would make the next master deploy destroy the certificate."
  type        = list(string)
  default     = ["results.ppcrv.org"]
}
```

Commit and push. Do not commit `dump.rdb`, the sample CSVs, or other untracked scratch files.

```bash
git add infra/terraform/cloudfront_custom_domain.tf infra/terraform/variables.tf
git commit -m "feat(infra): ACM certificate for results.ppcrv.org"
git push -u origin feature/cloudflare-docs
```

Open the PR into `master` and merge it.

**Gate:** PR merged. Proceed to Step 2.

---

## Step 2: Confirm the pipeline is green

Merging triggers `build-and-push-etl`, whose `deploy` job runs the Terraform apply.

Expect `Plan: 1 to add, 5 to change, 0 to destroy`. The one addition is the certificate. The five
changes are pre-existing drift that any deploy would pick up. **Nothing is destroyed.** All five
were checked against live AWS and are safe: see
[Appendix B](#appendix-b-expected-terraform-drift).

**Gate: workflow green. Proceed to Step 3.**

---

## Step 3: Read the validation record

```bash
terraform -chdir=infra/terraform output -json acm_validation_records
```

Read-only. Output looks like:

```json
[
  {
    "name":  "_a1b2c3d4e5f67890abcdef.results.ppcrv.org.",
    "type":  "CNAME",
    "value": "_9f8e7d6c5b4a32100fedcba.jkmtscgxvp.acm-validations.aws."
  }
]
```

The hashes are generated by AWS and unique to this certificate; they cannot be known in advance.

Fallback if the Terraform output is unavailable:

```bash
aws acm describe-certificate --profile ppcrv-prod --region us-east-1 \
  --certificate-arn "$(terraform -chdir=infra/terraform output -raw acm_certificate_arn)" \
  --query 'Certificate.DomainValidationOptions[].ResourceRecord' --output table
```

**Gate: you have `name` and `value`. Proceed to Step 4.**

---

## Step 4: Hand the Cloudflare Admin everything, once

This is the **only** step the Cloudflare Admin performs. Everything they need is below, so there
is no back and forth: they add both records and all settings in one sitting, then they are done.

Fill in the two blanks in Record 1 from your Step 3 output, then send the whole block.

> ### Cloudflare changes for `ppcrv.org` (one sitting, nothing else needed afterwards)
>
> Everything below is additive. Two new subdomain records; the existing site, mail and cpanel
> records are untouched.
>
> **1. DNS, Add record: certificate validation**
>
> | Field | Value |
> |---|---|
> | Type | `CNAME` |
> | Name | `<paste the "name" value>` |
> | Content | `<paste the "value" value>` |
> | Proxy status | **DNS only (grey cloud)** |
> | TTL | Auto |
>
> The grey cloud is required here. A proxied record makes Cloudflare answer with its own
> addresses instead of the CNAME value, and the certificate can never validate.
>
> After saving, check it reads `_a1b2....results.ppcrv.org` and **not**
> `_a1b2....results.ppcrv.org.ppcrv.org`. Cloudflare usually trims the zone suffix on paste but
> occasionally doubles it.
>
> Please leave this record in place permanently. It is re-checked on certificate renewal.
>
> **2. DNS, Add record: the app**
>
> | Field | Value |
> |---|---|
> | Type | `CNAME` |
> | Name | `results` |
> | Content | `dw0jiye9e8sr0.cloudfront.net` |
> | Proxy status | **Proxied (orange cloud)** |
> | TTL | Auto |
>
> The orange cloud is what puts Cloudflare in the request path. A grey cloud would send visitors
> straight to AWS and make the planned lockdown impossible.
>
> **3. SSL and speed settings**
>
> | Where | Setting | Set to |
> |---|---|---|
> | SSL/TLS, Overview | Encryption mode | **Full (strict)** |
> | SSL/TLS, Edge Certificates | Always Use HTTPS | **On** |
> | Speed, Optimization | Rocket Loader | **Off** |
> | Speed, Optimization | Auto Minify, Mirage, Polish | **Off** |
>
> **4. Caching, Cache Rules.** Create these two, in this order.
>
> Rule 1, `bypass-api`:
>
> | Field | Value |
> |---|---|
> | Expression | `starts_with(http.request.uri.path, "/api/")` |
> | Cache eligibility | **Bypass cache** |
>
> This one matters: the API sends no cache headers of its own, so without this rule a future
> caching change could serve stale election results.
>
> Rule 2, `cache-map-data`:
>
> | Field | Value |
> |---|---|
> | Expression | `starts_with(http.request.uri.path, "/analytics/data/")` |
> | Cache eligibility | **Eligible for cache** |
> | Edge TTL | **Override origin**, 1 day |
>
> The app's JavaScript and CSS under `/_next/static/` already cache automatically: they carry
> `immutable` headers and Cloudflare caches those file types by default. No rule needed.
>
> **Please do not enable "Cache Everything" for this site.** The app's pages return
> `s-maxage=31536000`, which CloudFront ignores but Cloudflare would honour. Enabling it would pin
> the results pages at the edge for a year. Cloudflare's defaults do not cache pages, so leaving
> this alone is the safe posture.
>
> ### Expected: the hostname will not work yet
>
> Until the AWS side is finished, `https://results.ppcrv.org` returns an error, most likely
> **526**, possibly **403**. **This is expected and does not mean you did anything wrong.** AWS
> has to attach the certificate before the hostname resolves properly, and that happens after your
> part. Nothing points at this hostname today, so nothing is broken in the meantime.
>
> Just confirm the two records and four settings are saved. No verification needed on your side,
> and nothing further to do.

**Gate: Admin confirms both records and the settings are saved. Proceed to Step 5.**

---

## Step 5: Confirm the certificate is issued

```bash
aws acm describe-certificate --profile ppcrv-prod --region us-east-1 \
  --certificate-arn "$(terraform -chdir=infra/terraform output -raw acm_certificate_arn)" \
  --query 'Certificate.Status' --output text
```

Usually a few minutes. `PENDING_VALIDATION` means the DNS record is missing, wrong, or still
propagating.

**Gate: must read `ISSUED`. Do not proceed otherwise, or Step 7 fails the deploy.**

---

## Step 6: Create PR 2 (attach the alias)

Three edits.

**Edit 1:** append to `infra/terraform/modules/cloudfront/variables.tf`:

```hcl
variable "aliases" {
  type        = list(string)
  default     = []
  description = "Alternate domain names on the distribution. acm_certificate_arn must cover every entry."
}

variable "acm_certificate_arn" {
  type        = string
  default     = ""
  description = "ACM certificate ARN (us-east-1) covering the aliases. Empty = default *.cloudfront.net certificate."
}
```

**Edit 2:** in `infra/terraform/modules/cloudfront/main.tf`, add `aliases` to the distribution
header and replace the certificate block:

```hcl
resource "aws_cloudfront_distribution" "this" {
  enabled          = true
  is_ipv6_enabled  = true
  price_class      = "PriceClass_200"
  comment          = "${local.name_prefix} web (Path B)"
  aliases          = var.aliases          # <-- add
  retain_on_delete = false
```

```hcl
  viewer_certificate {
    cloudfront_default_certificate = var.acm_certificate_arn == "" ? true : null
    acm_certificate_arn            = var.acm_certificate_arn == "" ? null : var.acm_certificate_arn
    ssl_support_method             = var.acm_certificate_arn == "" ? null : "sni-only"
    minimum_protocol_version       = var.acm_certificate_arn == "" ? null : "TLSv1.2_2021"
  }
```

The conditionals keep the module working with no hostname set, which is what makes the rollback a
one-line change.

**Edit 3:** in `infra/terraform/main.tf`, inside `module "cloudfront"` (around line 155).

> **Careful:** `origin_verify_secret = module.secrets.origin_verify_secret` appears **twice** in
> this file, once in the ALB module call and once in CloudFront. Make sure you are editing the
> `module "cloudfront"` block.

```hcl
module "cloudfront" {
  source = "./modules/cloudfront"

  project     = var.project
  environment = var.environment
  region      = var.region

  alb_dns_name = module.alb.alb_dns_name

  origin_verify_secret = module.secrets.origin_verify_secret

  aliases             = var.public_hostnames                          # <-- add
  acm_certificate_arn = try(aws_acm_certificate.public[0].arn, "")    # <-- add

  depends_on = [module.alb]

  tags = local.common_tags
}
```

**Edit 4:** in `infra/terraform/main.tf`, inside `module "etl_storage"` (around line 220), widen
the S3 upload CORS origins.

The ETL dashboard PUTs the file **straight from the browser to S3** using a presigned URL, and
`s3-upload.ts` sets a `Content-Type` header, which forces a CORS preflight. That hop never touches
Cloudflare or CloudFront, so S3 must allow the new origin by name. Without this, uploads from
`results.ppcrv.org` fail the preflight with *"No 'Access-Control-Allow-Origin' header"* while
every other page works normally.

```hcl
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
```

Merge into `master`.

**Gate: PR merged. Proceed to Step 7.** Expect `0 to add, 2 to change, 0 to destroy`: the
distribution and the S3 CORS rule.

---

## Step 7: Confirm the deploy, then verify the alias

Expect one change: `~ module.cloudfront.aws_cloudfront_distribution.this`, adding `aliases` and
swapping `viewer_certificate`. Stop and investigate if anything touches the origin, the cache
behaviours, or the `x-origin-verify` header. The distribution redeploys across the edge network,
so allow 5 to 15 minutes after the workflow finishes.

Verify CloudFront answers to the new hostname, before any DNS exists:

```bash
# The default AWS URL must still work
curl -s -o /dev/null -w "default  %{http_code}\n" https://dw0jiye9e8sr0.cloudfront.net/

# --resolve tests the alias without waiting for Cloudflare DNS
CFIP=$(dig +short dw0jiye9e8sr0.cloudfront.net | head -1)
curl -s -o /dev/null -w "alias    %{http_code}\n" \
  --resolve "results.ppcrv.org:443:$CFIP" https://results.ppcrv.org/
```

**Gate: both must return `200`.** A `403` on the second means the alias did not attach. A
certificate error means the wrong certificate is attached. Proceed to Step 8.

---

## Step 8: Verify the live site

The Cloudflare Admin finished in Step 4, so this is yours to run. Nothing here needs dashboard
access.

```bash
BASE=https://results.ppcrv.org

# 1. Traffic reaches the origin. Expect 200 on both.
curl -s -o /dev/null -w "home  %{http_code}\n" $BASE/
curl -s -o /dev/null -w "api   %{http_code}\n" $BASE/api/last-updated

# 2. Cloudflare is in the path and caching works.
#    Expect "server: cloudflare" on both, and cf-cache-status MISS then HIT.
ASSET=$(curl -s $BASE/ | grep -o '/_next/static/[^"]*\.js' | head -1)
curl -s -D - -o /dev/null "$BASE$ASSET" | grep -iE "^(cf-cache-status|server):"
curl -s -D - -o /dev/null "$BASE$ASSET" | grep -iE "^(cf-cache-status|server):"

# 3. Streaming is not buffered. Expect output within seconds, then more every ~25s.
curl -N --max-time 35 $BASE/api/events/results
```

Two cache misses in a row can mean the requests hit different edge locations; retry a couple of
times before treating it as a failure.

If check 1 returns **526**, the certificate did not attach: re-check Step 7. If it returns
**403**, the alias did not attach: also Step 7. Either way the fix is on the AWS side, not
Cloudflare's.

**Gate: all three pass. Proceed to Step 9.**

---

## Step 9: Application testing

Run these yourself against `https://results.ppcrv.org`:

- [ ] Log in as admin. Land on `/user-management`. Hard-refresh: no redirect loop.
- [ ] Log in as a volunteer. Land on `/validate`.
- [ ] Upload reference CSVs then `results.csv` at `/etl-dashboard` (this is the CORS check: the
      browser PUTs direct to S3, bypassing Cloudflare), trigger a run, watch it
      complete. Confirm `/api/last-updated` moves and `/results` renders it.
- [ ] Scan a QR at `/qr-scanner` (camera needs HTTPS, which Cloudflare provides).
- [ ] Open `/barmm/sectoral-women` and leave it a minute: results show and the live connection
      holds.
- [ ] Create and delete a test user, exercising a POST body through Cloudflare.

These cover cookies, streaming, request bodies and presigned uploads. Note the ETL file upload
goes browser to S3 directly and does not traverse Cloudflare; the dashboard's control calls do.

**Gate: all pass. Proceed to Step 10.**

---

## Step 10: Announce the new URL

Tell the team to use `https://results.ppcrv.org`. Re-point any uptime monitors, bookmarks,
scripts or documentation that currently hit `dw0jiye9e8sr0.cloudfront.net`. **Phase 2 will return
403 to anything still using it.**

**Gate: announcement sent, monitors moved. Proceed to Step 11.**

---

## Step 11: Soak

Let it run on the Cloudflare URL and check Cloudflare analytics for an abnormal error rate.

> **What happened here, 2026-09-10.** The soak as originally written was not possible: the public
> is only permitted to access the site on election day (2026-09-14), so no organic traffic exists
> beforehand. Waiting 24 to 48 hours would only have idled the URL.
>
> A synthetic check was run instead, from the Manila PoP (`cf-ray ...-MNL`):
>
> | Check | Result |
> |---|---|
> | 120 requests, 12 parallel, `/` and `/api/last-updated` | 100 percent `200`, avg 122ms, max 271ms |
> | Challenges or rate limiting triggered | none |
> | Latency via Cloudflare vs direct CloudFront | 187ms vs 135ms (about 52ms for the extra hop) |
> | Static asset edge caching | working, though `MISS`/`HIT` varies by edge server on a cold cache |
> | SSE held open, both paths | 150s with 5 heartbeats, identical through Cloudflare and direct |
>
> The SSE test is the one worth noting: an earlier single run dropped at 50s and did not
> reproduce. Both paths then behaved identically, so Cloudflare is not the differentiator, and the
> app has EventSource auto-reconnect plus a 30s polling fallback. Treat it as unexplained rather
> than resolved.
>
> This is a correctness check under mild concurrency from one machine. It is **not** a capacity
> test, and the election-day load of roughly 50M requests over two days has never been exercised
> end to end through Cloudflare.

**Gate: Phase 1 complete.**

---

# Before election day (2026-09-14)

Change as little as possible in the final days. Everything below except the first item is
deliberately deferred until after the election.

## Required: confirm Cloudflare is not challenging visitors

This is the one setting that can actively break a voter's access, and it needs the Cloudflare
Admin. Ask them to confirm:

| Where | Setting | Must be |
|---|---|---|
| Security, Bots | Bot Fight Mode | **Off** |
| Security, Settings | Security Level | **Essentially Off** or **Low** |

Bot Fight Mode issues JavaScript challenges. If it is on, some visitors get an interstitial
instead of results, and it can break the SSE connection outright. Security Level defaults to
**Medium**, which challenges addresses it considers suspicious; a large share of Philippine mobile
traffic can trip that.

Verify afterwards that a normal request still returns `200` and carries no challenge:

```bash
curl -s -D - -o /dev/null https://results.ppcrv.org/ | grep -iE "^(HTTP|cf-mitigated|server):"
```

## Deliberately NOT done before the election

| Item | Why it waits |
|---|---|
| Phase 2 WAF lockdown | Removes the ability to isolate Cloudflare from AWS while debugging. See the deferral note below. |
| SSL/TLS to Full (strict) | Working fine on Full. No functional gain, and it is a change during a freeze. |
| Security headers, especially HSTS | Browsers cache HSTS for its full max-age. If anything goes wrong with HTTPS on the day, you are locked in with no way back. |

## Freeze

No ingress changes from **2026-09-12**. That covers DNS records, Cloudflare proxy status, SSL
mode, cache rules, and any Terraform touching CloudFront. Application deploys are unaffected: they
go to ECR, ECS and the ALB, and never traverse CloudFront.

## If something breaks on the day

The fastest lever is Cloudflare-side and takes seconds: set the `results` DNS record to **DNS only
(grey cloud)**, which bypasses Cloudflare's proxy and sends visitors straight to CloudFront. That
works only while Phase 2 is unapplied, which is one more reason it is deferred.

The AWS URL `https://dw0jiye9e8sr0.cloudfront.net` also remains available to the team throughout
for isolating whether a problem is Cloudflare's or AWS's.

---

# Phase 2: lock CloudFront to Cloudflare

Makes `results.ppcrv.org` the only entry point by rejecting anything that does not come from
Cloudflare's edge.

> **This breaks direct access to the AWS URL, by design.** After it, both
> `dw0jiye9e8sr0.cloudfront.net` and any direct hit on the alias return 403.
>
> **Cloudflare becomes a hard dependency.** If Cloudflare is down, the app is unreachable and
> there is no bypass. The escape hatch is [Rollback](#rollback), about two minutes.
>
> **Cost:** AWS WAF is billed separately. $5/month per Web ACL, $1/month per rule, $0.60 per
> million requests. At ~50M election-window requests, budget roughly $30 for the event plus $6
> per month baseline.
>
> Apply during a low-traffic window with the Cloudflare Admin reachable. Phase 2 needs **no
> Cloudflare Admin involvement at all** -- it is entirely Terraform and AWS, and is invisible from
> the Cloudflare dashboard.

> ## DEFERRED until after 2026-09-14
>
> **Decision taken 2026-09-10. Do not merge PR 3 before election day.**
>
> The original case for applying Phase 2 first assumed `dw0jiye9e8sr0.cloudfront.net` was a
> discoverable bypass around Cloudflare's protections. It is not: the URL was never broadcast
> beyond the small team, and Cloudflare's proxying now hides it from DNS entirely (a lookup of
> `results.ppcrv.org` returns Cloudflare IPs, never the CNAME target). Response headers were
> checked too and leak no distribution hostname.
>
> That removes most of the benefit while the cost stays. Phase 2 takes away the only way to answer
> "is this Cloudflare or AWS?" during a one-shot, two-day event that cannot be reproduced
> afterwards. Debugging capability on election day is worth more than hardening that can be
> applied at any time.
>
> Phase 2 is hygiene, not protection needed on the day. Apply it once the election is over.

---

## Step 12: Re-check Cloudflare's published IP ranges

The lists below were verified 2026-09-08. A stale list blocks live traffic, so re-check before
merging:

```bash
curl -s https://www.cloudflare.com/ips-v4
curl -s https://www.cloudflare.com/ips-v6
```

Diff against the `addresses` lists in Step 13 and update any differences.

**Gate: lists current. Proceed to Step 13.**

---

## Step 13: Create PR 3 (the WAF)

Create `infra/terraform/cloudfront_waf.tf`:

```hcl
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
```

Append to `infra/terraform/modules/cloudfront/variables.tf`:

```hcl
variable "web_acl_id" {
  type        = string
  default     = ""
  description = "WAFv2 Web ACL ARN (scope CLOUDFRONT) attached to the distribution. Empty = no WAF."
}
```

Add one line to the distribution in `infra/terraform/modules/cloudfront/main.tf`:

```hcl
  aliases          = var.aliases
  web_acl_id       = var.web_acl_id          # <-- add
  retain_on_delete = false
```

And one line to the `module "cloudfront"` call in `infra/terraform/main.tf`:

```hcl
  aliases             = var.public_hostnames
  acm_certificate_arn = try(aws_acm_certificate.public[0].arn, "")
  web_acl_id          = aws_wafv2_web_acl.cloudflare_only.arn    # <-- add
```

Merge into `master`.

**Gate: PR merged. Proceed to Step 14.**

---

## Step 14: Verify the lockdown

Expect `+ 2 ip sets, + 1 web acl, ~ distribution`. Allow 5 to 15 minutes for the distribution to
redeploy.

**First confirm the site is still up.** This is the check that matters:

```bash
curl -s -o /dev/null -w "cloudflare home  %{http_code}\n" https://results.ppcrv.org/
curl -s -o /dev/null -w "cloudflare api   %{http_code}\n" https://results.ppcrv.org/api/last-updated
```

Expect `200` on both. **If you get 403, go straight to [Rollback](#rollback).** The allowlist is
not matching Cloudflare's edge.

Then confirm the old door is shut, from an ordinary internet connection (not inside AWS):

```bash
curl -s -o /dev/null -w "direct home   %{http_code}\n" https://dw0jiye9e8sr0.cloudfront.net/
curl -s -o /dev/null -w "direct login  %{http_code}\n" https://dw0jiye9e8sr0.cloudfront.net/login
```

Expect `403` on both. Still `200` means the distribution has not finished deploying.

Then re-run the three checks from Step 8 and the login and streaming items from Step 9. No
Cloudflare involvement is needed: the WAF change is entirely AWS-side and invisible to them.

**Gate: Cloudflare URL 200, direct URL 403, checks pass. Proceed to Step 15.**

---

## Step 15: Schedule the IP sync

This is the one way the setup can fail on its own. Cloudflare occasionally adds published ranges;
a stale allowlist blocks real traffic and looks like an outage with no deploy behind it.

- **Minimum:** a recurring quarterly calendar reminder, assigned to a named person, to re-fetch
  both lists (Step 12), diff, update and merge.
- **Before any high-stakes event:** re-check in the week before election day. Do not let the first
  check in months happen under load.
- **Recommended:** a scheduled Lambda that fetches both lists, calls `wafv2:update-ip-set` (scope
  `CLOUDFRONT`, `us-east-1`) and alerts on change. Raise as a follow-up ticket.

**Done.**

---

## Open follow-ups

Deliberately deferred. Neither blocks anything; both are worth closing when there is time.

### 1. Switch SSL/TLS mode to Full (strict)

**Status:** deferred 2026-09-09. Left on **Full**.

Observed during Step 4 verification: `results.ppcrv.org` returned `403` from CloudFront rather
than `526`, which indicates the zone is on **Full**, not **Full (strict)**.

Nothing is broken. Visitor to Cloudflare is fully encrypted and validated via Universal SSL, and
Cloudflare to CloudFront is encrypted. The gap is only that Cloudflare does not *verify* the
origin certificate on that middle hop, so a party able to intercept traffic between Cloudflare's
edge and AWS could in principle present a substitute certificate. Low likelihood between two major
networks, and Phase 2's WAF narrows it further, but strict is the correct end state.

It should pass now that the ACM certificate is attached: the certificate is publicly trusted,
unexpired (to 2027-03-26), and matches the hostname. This works regardless of whether Cloudflare
sends the SNI as `results.ppcrv.org` or as the CNAME target, because CloudFront presents a
certificate matching the SNI in both cases.

**To close it,** ask the Cloudflare Admin to set **SSL/TLS, Overview, Encryption mode** to
**Full (strict)**, then immediately:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://results.ppcrv.org/
```

`200` means done. `526` means Cloudflare rejected the origin certificate: revert to **Full** from
the same dropdown and investigate. No deploy or pipeline run is involved, the change takes effect
at the edge within seconds, and it is reversible just as fast.

This setting lives only in Cloudflare. No Terraform manages it, so no apply can change or revert
it.

### 2. Make the ETL Lambda zip reproducible

**Status:** open. See [Appendix B](#appendix-b-expected-terraform-drift) for the detail.

`data.archive_file` has no `excludes` and `requirements.txt` pins `redis>=5.0` unpinned, so the
zip hash differs on every build. This is why the plan reports ~26 drift changes instead of a
handful: the Lambda changing forces dependent IAM policy data sources to be re-read, and each
shows as an update. Harmless (`0 to destroy` every time) but it makes real changes harder to spot
in a plan. Worth its own PR.

---

## Rollback

### Phase 2: restore direct AWS access

Fast path, a few minutes. Set the pass-through in `infra/terraform/main.tf` back to empty and
merge:

```hcl
  web_acl_id = ""
```

Emergency path, about two minutes, when the site is down:

1. AWS Console, **WAF & Shield**, **Web ACLs**
2. Switch the region selector to **Global (CloudFront)**
3. Open `ppcrv-prod-cloudflare-only`
4. **Associated AWS resources**, select distribution `EBLV7V0ZZIZ1`, **Disassociate**

Direct CloudFront access resumes as soon as it deploys. **Afterwards revert the Terraform too**,
or the next deploy re-attaches the Web ACL and takes the site down again.

### Phase 1: stop using Cloudflare

Cloudflare side, under a minute, no AWS involvement: in **DNS**, set the `results` record to
**DNS only (grey cloud)** or delete it. Leave the certificate validation record in place;
removing it can invalidate the certificate on renewal.

AWS side, to remove the alias entirely, set the hostname list empty and merge:

```hcl
  default = []
```

The distribution reverts to the default `*.cloudfront.net` certificate and drops the alias. The
AWS URL works throughout, so there is no outage window. The certificate is harmless to leave in
place; destroying it is optional cleanup.

---

## Troubleshooting

The error code tells you which side is wrong.

| Symptom | Meaning | Fix |
|---|---|---|
| `403` with `x-cache: Error from cloudfront` | CloudFront does not recognise the hostname | The alias is not attached. Re-check Steps 6 and 7. |
| `421 Misdirected Request` | Certificate and hostname disagree on CloudFront | Confirm the hostname in `public_hostnames` matches the DNS record exactly. |
| Cloudflare error `526` | Cloudflare cannot validate the origin certificate | Certificate not attached yet. Finish Step 7, or temporarily set SSL mode to **Full** while checking. |
| Cloudflare error `522` or `524` | Origin not responding | Test the AWS URL directly. If also down, the problem is not Cloudflare. |
| Certificate stuck `PENDING_VALIDATION` | Validation record missing, doubled, or proxied | Check it is grey cloud and reads `_hash.results.ppcrv.org`, not `...ppcrv.org.ppcrv.org`. |
| Browser certificate warning | Universal SSL still issuing | Wait up to 15 minutes. Free plan covers `ppcrv.org` and one subdomain level, which `results.ppcrv.org` satisfies. |
| No `cf-cache-status` header | Record is grey cloud | Set the `results` record to Proxied (orange cloud). |
| Login loops back to the login page | Cache or cookie handling | Confirm no "Cache Everything" rule exists and Rocket Loader is off. |
| ETL upload fails, everything else works | S3 CORS does not list the new origin | Confirm Edit 4 of Step 6 was applied. Check with `aws s3api get-bucket-cors --bucket ppcrv-etl-023894313831-ap-southeast-1`. |
| Everything 403s after Phase 2 | Allowlist not matching Cloudflare | Roll back (above), then re-check the IP lists in Step 12. |
| A different `ppcrv.org` service broke | Wrong record edited | Only `results` and the validation record should have changed. Compare against the original 25 records. |

---

## Appendix A: Cloudflare settings reference

Consolidated view of the final Cloudflare state, for audit.

| Area | Setting | Value |
|---|---|---|
| DNS | `_<hash>.results.ppcrv.org` | CNAME to `..acm-validations.aws.`, **grey cloud**, permanent |
| DNS | `results` | CNAME to `dw0jiye9e8sr0.cloudfront.net`, **orange cloud** |
| SSL/TLS | Encryption mode | Full (strict) *(target; currently **Full**, see [Open follow-ups](#open-follow-ups))* |
| SSL/TLS | Always Use HTTPS | On |
| Speed | Rocket Loader | Off |
| Speed | Auto Minify / Mirage / Polish | Off |
| Caching | Cache Rule `bypass-api` | `starts_with(http.request.uri.path, "/api/")` to Bypass cache |
| Caching | Cache Rule `cache-map-data` | `starts_with(http.request.uri.path, "/analytics/data/")` to Eligible, Edge TTL override 1 day |
| Caching | Cache Everything | **Never enable** |
| Plan | Zone | Free. No paid features required. |

---

## Appendix B: expected Terraform drift

The Step 2 apply reports `1 to add, 5 to change, 0 to destroy`. The five changes pre-date this
work and would appear on any deploy. All were checked against live AWS on 2026-09-08. **None are
unused; none can be removed.**

| Resource | What changes | Assessment |
|---|---|---|
| `aws_kms_key_policy.secrets_sns_fanout` | `key_id` bare ID to full ARN | Cosmetic. Same key, policy unchanged. Key is `Enabled` and encrypts SSM SecureString secrets. Self-resolves after one apply. |
| `module.etl_trigger.aws_lambda_function.this` | `source_code_hash` | Redeploys identical source. Function is `Active`, python3.12, the live S3 to ETL trigger. **Will not self-resolve**, see below. |
| `module.github_oidc_ecr_push.aws_iam_openid_connect_provider.github` | Drops thumbprint `ab9d0263...` | Safe. Per AWS IAM docs, AWS verifies the JWKS endpoint TLS certificate using its trusted root CA library, and *"if your OIDC IdP relies on a certificate that is not signed by one of these trusted CAs, only then we secure communication using the thumbprints."* GitHub's certificate comes from a public CA in that library. |
| `...aws_iam_role.github_actions_deploy` | `assume_role_policy` shows as recomputed | **Verified no-op.** The live trust policy was compared against what the config generates: identical `sub`, `aud` and federated principal. It only shows as "known after apply" because the policy data source depends on the OIDC provider being touched. |
| `...aws_iam_role.github_actions_push` | same | same |

**Do not delete any of these.** The OIDC provider and both roles are what CI uses to authenticate:
`push` was last used 2026-09-02T11:29:48Z and `deploy` 2026-09-02T11:31:53Z, your most recent
deploy. Removing them breaks every deployment. The KMS key decrypts app secrets, and the Lambda
drives ETL processing.

**Residual risk on the thumbprint:** AWS falls back to thumbprint verification *"if we are unable
to retrieve the TLS certificate or if TLS v1.3 is required."* In that fallback an empty list would
fail. Unlikely, and it is the same posture as creating the provider without `--thumbprint-list`.

### The Lambda drift is structural

It reappears on every plan, because two things make the zip non-reproducible:

1. `data.archive_file` in `modules/etl-trigger/main.tf` has **no `excludes`**, so it zips
   `apps/etl/lambda/__pycache__/` plus 16 more `__pycache__` directories inside `vendor/`.
2. `apps/etl/lambda/requirements.txt` pins `redis>=5.0`, **unpinned**, and CI runs a fresh
   `pip install` before every apply.

Tested: deleting the local `__pycache__` changed the hash but still did not match the deployed
one, so `vendor/` contents are also a factor.

Optional fix, worth its own PR and unrelated to this work:

```hcl
data "archive_file" "lambda_zip" {
  type        = "zip"
  source_dir  = var.lambda_source_dir
  output_path = "${path.module}/build/lambda.zip"
  excludes    = ["__pycache__", "**/__pycache__"]
}
```

plus pinning an exact `redis==` version in `requirements.txt`. Expect one final redeploy, then it
should settle.

---

## Appendix C: how the design was verified

Recorded so the reasoning can be re-checked rather than taken on trust. All on 2026-09-08.

**CloudFront Host and SNI behaviour.** Probed the live distribution with `curl` using
`--resolve` and an overridden `Host` header, producing the 200 / 403 / 421 table above. This is
what rules out a plain DNS record and forces the ACM certificate plus alias.

**Cache headers from the origin.** Measured directly:

| Path | `cache-control` | Consequence |
|---|---|---|
| `/_next/static/*.js` | `public, max-age=31536000, immutable` | Cloudflare caches by default. No rule needed. |
| `/` | `s-maxage=31536000` | CloudFront ignores it (TTL 0) but Cloudflare would honour it. Hence the "Cache Everything" warning. |
| `/api/last-updated` | none | Hence the explicit bypass rule. |
| `/analytics/data/*.json` | `public, max-age=0` | Not cached by default; hence the Edge TTL override. |

**Cloudflare IP ranges.** Fetched from `cloudflare.com/ips-v4` and `/ips-v6`, not copied from
memory. 15 IPv4 and 7 IPv6 prefixes.

**Terraform.** The complete final configuration (certificate, alias, WAF together) passes
`terraform validate` and `terraform fmt -check` against a copy of the real workspace. Every HCL
block in this runbook is taken from that validated config.

**IPv6 in the WAF.** The distribution has `is_ipv6_enabled = true`, so an IPv4-only allowlist
would drop any Cloudflare edge connecting over IPv6. That is why Step 13 defines two IP sets
joined by an `or_statement`.

**Drift.** The five items in Appendix B were read live via the AWS API: OIDC provider
thumbprints, both role trust policies and last-used timestamps, KMS key state, and the Lambda's
deployed `CodeSha256`.
