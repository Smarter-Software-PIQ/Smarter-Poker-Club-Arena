# 2026-12-18: The alarm names which side lost its connection (incidents `e2e05fc7`, `e3a900aa`)

## What happened

At 04:50:53 Chicago the hosting provider blocked the public addresses of all seven servers because an invoice was overdue (read from the provider account by the lightning prime time lane, COORDINATION-INBOX 14:25Z and 16:12Z). engine-01 lost the internet until about 10:18 Chicago. It runs both the game engine and the monitoring, so:

- games stopped, and Alertmanager could reach neither the inbox nor the mail server;
- the owner received two emails. One said smarter.poker "has not answered the monitoring host", the other counted 315 failed deliveries.

smarter.poker was up throughout: Vercel served player pages at 06:06, 06:11 and 06:13 Chicago, and the database recorded other alerts all morning.

## Why the alarm pointed at the wrong thing

`collect-monitoring-health.sh` asked one destination, smarter.poker. One destination cannot separate "it is down" from "I have no internet", and the rule's text chose the first. The two alerts are one event, but the email route grouped by alert name, so the owner got two emails. Expiry notices used the same email and were headed "alerts cannot reach the inbox", which was not true of them.

## What changed

- The collector asks two control hosts on unrelated networks in the same run and publishes `smarter_poker_monitoring_host_egress_ok`.
- `WorldHubUnreachableFromMonitoring` is two exclusive rules. `world_hub_unreachable` fires while engine-01 still reaches the internet, or when the control reading is missing. `monitoring_host_isolated` fires when it reaches nothing, says so, and points at the provider account.
- The two road-down alerts share one email. Domain and certificate notices have their own route, subject and heading.

## What this does not do

A server with no internet cannot send this email until it is back. The live signal for that case comes from outside the host: `EngineUnreachable`, which is fixed separately (it was muted from 04:00 to 06:00), and the owner page being built on `fix/a-provider-suspension-pages-the-owner`. Nothing in the repository can pay an invoice.

Pinned by `tests/world-hub-web-pause-probe.law.test.ts`, `tests/monitoring/monitoring-host-isolation.test.yml`, `tests/a-production-domain-is-watched-before-it-lapses.law.test.ts` and `tests/the-owner-hears-only-money.law.test.ts`.
