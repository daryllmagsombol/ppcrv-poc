# Election Day Incident Runbook

One page. Find the alarm, do the thing. Written 2026-09-13 for the 2026-09-14 election.

**Everything below is reversible.** Nothing here requires a deploy, a PR, or Terraform.

---

## Setup you must confirm BEFORE the day

- [ ] **Confirm both SNS email subscriptions.** AWS emailed two confirmation links to
      `edsel.ardales@novare.com.ph` (topics `ppcrv-prod-alerts` and `ppcrv-prod-etl-failures`).
      **Unconfirmed = every alarm fires into the void and you are blind.** Verify with:
      ```bash
      aws sns list-subscriptions --region ap-southeast-1 --profile ppcrv-prod \
        --query 'Subscriptions[?contains(TopicArn,`ppcrv`)].{topic:TopicArn,arn:SubscriptionArn}' --output table
      ```
      Anything still reading `PendingConfirmation` is not working.
- [ ] Cloudflare Admin reachable, and ideally the cache rule below pre-created but **disabled**.

---

## The three levers, fastest first

| # | Lever | Time | Who |
|---|---|---|---|
| 1 | Cloudflare cache rule on results endpoints | ~2 min | Cloudflare Admin |
| 2 | Scale API tasks | ~1-2 min | You (AWS CLI) |
| 3 | Cloudflare "Under Attack" mode | seconds | Cloudflare Admin |

### Lever 1 — Cache the results endpoints (best for legitimate overload)

Collapses a burst of thousands of requests into roughly one origin hit per edge location.
In Cloudflare, **Caching → Cache Rules**, ordered **ABOVE** the existing `bypass-api` rule:

- Expression:
  `http.request.method eq "GET" and (http.request.uri.path eq "/api/results" or http.request.uri.path eq "/api/last-updated" or http.request.uri.path eq "/api/contests")`
- Cache eligibility: **Eligible for cache**
- Edge TTL: **Override origin, 10 seconds**
- Query string: **include all in cache key** (the pages call `/api/results?level=national`)

**Three ways to get this wrong — check all three:**
1. It must sit ABOVE `bypass-api`, or it never matches.
2. It must NEVER match `/api/events/results`. Caching the SSE stream breaks push for every
   client, they all fall back to 30s polling, and origin load goes UP, not down.
3. It must never match `/api/auth/*`, `/api/scan/*`, `/api/users/*`, `/api/etl/*`.

Cost: results up to 10s staler. Reverse by disabling the rule.

### Lever 2 — Scale API tasks

```bash
aws ecs update-service --cluster ppcrv-prod --service ppcrv-prod-api \
  --desired-count 12 --region ap-southeast-1 --profile ppcrv-prod
```
Autoscaling already covers sustained load (6→24 on CPU 50%), but it reacts on a 1-3 min
loop. This is the manual override when you don't want to wait. ~$0.03/task/hour.
**Will not be reverted** unless a deploy runs afterwards.

### Lever 3 — Under Attack mode

Cloudflare → Security → Settings → Security Level → **I'm Under Attack**.
Only for an actual attack. It challenges real users too.

---

## Alarm → cause → action

### `ppcrv-prod-alb-p95-latency`  (p95 > 2s)
**The expected failure mode.** Every SSE client refetches simultaneously on each ETL
publish with no jitter, so a burst lands all at once.
→ **Lever 1**, then Lever 2. Autoscaling will not save you here; the burst drains in
15-100s, faster than it can react.

### `ppcrv-prod-alb-target-5xx`  (app erroring)
```bash
aws logs tail /ecs/ppcrv-prod-api --since 10m --region ap-southeast-1 --profile ppcrv-prod
```
→ If Redis-related, see the Redis alarms. If widespread, Lever 2 then check Aurora.

### `ppcrv-prod-alb-elb-5xx`  (load balancer itself 5xx)
Usually **no healthy targets**. More serious.
```bash
aws elbv2 describe-target-health --region ap-southeast-1 --profile ppcrv-prod \
  --target-group-arn arn:aws:elasticloadbalancing:ap-southeast-1:023894313831:targetgroup/ppcrv-prod-web-tg/26ffb5b4a88d5ab1
```
→ Check ECS service events (below). If tasks are failing to start, look for a bad image
or a failing health check.

### `ppcrv-prod-{api,web}-unhealthy-hosts`
```bash
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-web \
  --region ap-southeast-1 --profile ppcrv-prod --query 'services[0].events[0:5].message'
```
→ **Known past cause:** Next.js binding to the container hostname instead of `0.0.0.0`,
which failed the `127.0.0.1` container health check. Fixed by `HOSTNAME=0.0.0.0` in the
web task definition. If it recurs, confirm that env var is still present.

### `ppcrv-prod-{api,web}-running-below-floor`
Tasks are dying or failing to place.
→ Read service events as above. If capacity-related, Lever 2.

### `ppcrv-prod-redis-cpu` / `ppcrv-prod-redis-evictions`
**Redis is a single node with no failover and it is the most fragile piece.** Losing it
degrades every public endpoint to blocking DuckDB queries, which is the worst case under
load. Evictions mean the 1.37 GiB node is full (old version-keyed result sets linger 24h).
→ Apply **Lever 1** immediately to cut read volume. Do NOT attempt a node type change or
failover during the event; there is no replica and the change is disruptive.

### `ppcrv-prod-etl-dlq-depth` / an ETL failure email
**Results have stopped updating.** The site still serves the last good data.
→ Check the ETL Dashboard run status, then:
```bash
aws logs tail /ecs/ppcrv-prod-etl --since 30m --region ap-southeast-1 --profile ppcrv-prod
```
→ Re-trigger the run from the ETL Dashboard. This is a data-freshness problem, not an
availability problem; do not scale anything.

---

## Health check, any time

```bash
for P in "/" "/login" "/api/last-updated" "/api/results?level=national" "/barmm/sectoral-women"; do
  printf "%-32s " "$P"
  curl -sS -o /dev/null -w 'http=%{http_code} t=%{time_total}s\n' --max-time 20 "https://results.ppcrv.org$P"
done
aws ecs describe-services --cluster ppcrv-prod --services ppcrv-prod-api ppcrv-prod-web \
  --region ap-southeast-1 --profile ppcrv-prod \
  --query 'services[].{svc:serviceName,desired:desiredCount,running:runningCount}' --output table
```

---

## Known-good baseline

| Thing | Value |
|---|---|
| API tasks | 6 (autoscale 6-24, CPU 50%) |
| Web tasks | 3 (autoscale 3-12, CPU 50%) |
| Aurora | min 1 / max 8 ACU, autoscales |
| Redis | `cache.t3.small`, single node, **no failover** |
| Public URL | `https://results.ppcrv.org` (Cloudflare → CloudFront → ALB) |
| CloudFront direct | `dw0jiye9e8sr0.cloudfront.net` — still public by design, bypasses Cloudflare |
| Region / account | `ap-southeast-1` / `023894313831` |

## Do NOT do these during the event

- **Do not apply Cloudflare runbook Phase 2** (the WAF IP allowlist). A stale IP list
  403s all traffic with no bypass.
- **Do not merge to `master`** unless you must. Every merge touching `infra/terraform/**`
  rebuilds the ETL image from unpinned dependencies and would need an ETL re-test.
- **Do not change the Redis node type.** No replica; the change is disruptive.
