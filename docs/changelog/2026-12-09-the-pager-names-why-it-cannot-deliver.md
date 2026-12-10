# 2026-12-09: The pager names why it cannot deliver (incident `567fc8dd` PagerDeliveryFailing)

## What happened

At 09:58:59 Chicago the smarter.poker registration lapsed and the registrar parked
the name (nameservers moved to parking hosts, the name resolved to parking
addresses). Alertmanager on engine-01 posts every alert to
`https://smarter.poker/api/internal/alertmanager-page`, and every POST failed in
the TLS handshake: 48 failed attempts in fifteen minutes, `PagerDeliveryFailing`
from 11:17 Chicago. The last Alertmanager row before the lapse was 09:51:48
Chicago; the next arrived at 12:06:10 Chicago, once the renewed delegation
(`ns1/ns2.vercel-dns.com`) reached engine-01's resolver. Openclaw probes on the
same host logged the same `SSLError` against smarter.poker in the window.

Evidence that it was the name and not the receiver: the World Hub production
deployment served normally throughout (Vercel runtime logs on `smarter.poker`),
no `fn_record_operational_alerts` call failed, and
`smarter_private.reliability_intake_rejections` is empty for the day. Nothing was
lost: Alertmanager held the groups and delivered the current state at 12:06
(`HorseBrainOutsideDomainSurge` resolved, `OpenClawJobsHaveGoneSilent`,
`PagerDeliveryFailing` itself), and the episode resolved at 12:21 Chicago.

The registration was renewed by the owner (visible to 2027-12-09). Registration
auto-renew is owned by the engine DNS investigation.

## What changed

- `server/scripts/collect-monitoring-health.sh`: a smarter.poker probe that gets
  no HTTP status now publishes `smarter_poker_web_probe_curl_exit_code` and
  `smarter_poker_web_probe_failure{kind="dns|connect|tls|timeout|other"}`.
- `WorldHubUnreachableFromMonitoring` (critical, 5 minutes on
  `smarter_poker_web_health_collect_ok == 0`) names the cause one step before
  `PagerDeliveryFailing`, with the RDAP and nameserver checks in its text.
- `PagerDeliveryFailing`'s description sends a status-less failure to that alert
  and to the registration check instead of the 402/401/503 paths.
- Migration `20261210053117` classifies the new alert as `monitoring_self`.
- Pinned by `tests/world-hub-web-pause-probe.law.test.ts`.
