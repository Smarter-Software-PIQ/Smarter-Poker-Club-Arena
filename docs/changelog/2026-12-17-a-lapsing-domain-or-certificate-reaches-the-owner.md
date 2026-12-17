# A Lapsing Domain Or Certificate Reaches The Owner (2026-12-17)

Follow-up to incident `567fc8dd`. The smarter.poker registration lapsed at
09:58:59 Chicago on 2026-12-09 and took the site, the API, the engine's
health checks and every Alertmanager delivery down until it was renewed. The
2026-12-10 watch read the date, but the owner, the only person who can pay a
registrar, heard of it only 7 days out and only by email. A lapsing TLS
certificate fails everything the same way and was watched only by a weekly
GitHub issue that reaches no inbox.

## What The Platform Stands On (Read 2026-12-17)

| Name                    | Kind         | Ends (Chicago) | Renews                    |
| ----------------------- | ------------ | -------------- | ------------------------- |
| smarter.poker           | registration | Dec 9, 2027    | NameCheap (owner payment) |
| bekavactrading.com      | registration | Apr 13, 2027   | Network Solutions         |
| pepnationlab(s).com     | registration | May 21, 2027   | NameCheap                 |
| pepnationrx.com         | registration | May 22, 2027   | NameCheap                 |
| \*.smarter.poker        | certificate  | Feb 13, 2027   | Vercel, automatic         |
| engine.smarter.poker    | certificate  | Mar 13, 2027   | certbot on engine-01      |
| ca-static.smarter.poker | certificate  | Jan 30, 2027   | certbot on estate-ci-1    |

Registrar auto-renew is not visible to any agent tool (RDAP does not carry
it, and Vercel only hosts the smarter.poker zone), so the alerts below do
not depend on it. Outside Club Arena: the Vercel certificate for
www.pepnationlab.com ends Dec 22, 2026 with no replacement issued; that name
has no project domain in this Vercel team, so nothing served by Vercel uses
it. Recorded, not changed.

## What Changed

- `collect-monitoring-health.sh` reads the certificate each production host
  serves (smarter.poker, commander, bus, engine, ca-static, auth) at most
  every six hours into `smarter_poker_tls_cert_expiry.prom`, keeping the
  last end date on a failed read and saying `check_ok 0`.
- New alerts: `DomainRegistrationExpiresWithin21Days` (critical),
  `TlsCertificateExpiresWithin21Days` (warning, inbox),
  `TlsCertificateExpiresWithin7Days` (critical) and
  `TlsCertificateExpiryUnreadable` (warning).
- Alertmanager: the 21-day domain alert and the 7-day certificate alert join
  the daily delivery-loss email to the owner's own address; the 21-day
  domain alert never reaches the hourly critical email.
- Migration `20261217184459`: the owner page route gains `domain_renewal`
  (21- and 7-day domain alerts, "Domain Renewal Due") and
  `certificate_expiry` (7-day certificate alert, "Certificate Renewal
  Failed"), each with its own episode clock; the four new alerts classify as
  `monitoring_self` in the data-only follow-on `20261217185313`. No Messenger message is added (owner decision
  "NARROW", 2026-12-10).

## Proof

- `tests/a-production-domain-is-watched-before-it-lapses.law.test.ts` runs
  the real collector against a stand-in curl for both reads.
- `tests/monitoring/name-and-certificate-expiry.test.yml` (promtool) fires
  each alert at the right day and not before.
- `infra/monitoring/test-tournament-routes.sh` (amtool) pins every route.
- The migration's probe drives a synthetic firing 21-day row through the
  real trigger, checks the owner was paged, and unwinds.
