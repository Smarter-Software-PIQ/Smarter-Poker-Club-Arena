# A production domain is watched before it lapses (2026-12-10)

Incident `567fc8dd` (PagerDeliveryFailing). The smarter.poker registration
lapsed at 09:58:59 Chicago on 2026-12-09 and the registrar parked the name;
the site, every API call and every Alertmanager delivery failed until Dan
renewed it (expiration now 2027-12-09T15:58:59Z, public RDAP, status
`auto renew period`). PR #13049 names the failure once it happens
(WorldHubUnreachableFromMonitoring). This change warns before it happens and
gives the "the pager is down" message a road that does not run through the
name that failed.

## Registration facts (read 2026-12-10, Chicago 01:40)

| Domain             | Registrar         | Expires (UTC)       | Source                        |
| ------------------ | ----------------- | ------------------- | ----------------------------- |
| smarter.poker      | NameCheap         | 2027-12-09 15:58:59 | rdap.identitydigital.services |
| bekavactrading.com | Network Solutions | 2027-04-13 13:42:06 | rdap.org (Verisign)           |
| pepnationlab.com   | NameCheap         | 2027-05-21 14:28:14 | rdap.org (Verisign)           |
| pepnationlabs.com  | NameCheap         | 2027-05-21 14:28:14 | rdap.org (Verisign)           |
| pepnationrx.com    | NameCheap         | 2027-05-22 18:04:25 | rdap.org (Verisign)           |

Vercel hosts the smarter.poker DNS zone (`serviceType: zeit.world`) but is not
its registrar, so the Vercel domain record's `renew: false` and
`expiresAt: null` say nothing about the registration, and no Vercel tool can
turn auto-renew on. The registrar's auto-renew setting is not exposed by RDAP
or any tool available to an agent; the alerts below do not depend on it.

## What changed

- `server/scripts/collect-monitoring-health.sh` reads each production
  domain's expiration from public RDAP (server chosen by the IANA bootstrap)
  at most every six hours into `smarter_poker_domain_expiry.prom`. A failed
  lookup reports `check_ok 0` and keeps the last date it read; it never
  invents one.
- `infra/monitoring/alert-rules.yml`, group `domain-registration`:
  `DomainRegistrationExpiresWithin30Days` (critical, operational inbox, no
  email), `DomainRegistrationExpiresWithin7Days` (critical, inbox and the
  owner email below), `DomainRegistrationExpiryUnreadable` (warning).
- `infra/monitoring/alertmanager.yml`: receiver `email-delivery-loss`
  (daniel@bekavactrading.com, not on smarter.poker), reached ONLY by
  `PagerDeliveryFailing`, `WorldHubUnreachableFromMonitoring` and the 7-day
  domain alert, repeat 24 h. Owner decision of 2026-12-10 (money-integrity
  summary only, no engine, drill, cutover or routine noise) is respected:
  this is the one case where the inbox that carries that summary cannot be
  reached. The existing `email-critical` (admin@smarter.poker) is unchanged.
  The sender stays alerts.smarter.poker, the only Resend-verified sending
  domain (Resend also has mail.smarter.poker), so a message sent during a
  lapse may be filtered as spam; the recipient mailbox itself survives.
- Classification migration `20261210074614`: the three alerts are
  `monitoring_self`, not `unclassified`.
- Law: `tests/a-production-domain-is-watched-before-it-lapses.law.test.ts`;
  route cases in `infra/monitoring/test-tournament-routes.sh` (run by the
  monitoring deploy with the real amtool).
