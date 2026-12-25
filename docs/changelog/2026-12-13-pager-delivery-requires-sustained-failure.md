# 2026-12-13: PagerDeliveryFailing and CriticalEmailDeliveryFailing require sustained failure (incident `0f8762c7`)

## What happened

At 2026-12-13 10:29:36 UTC (04:29:36 America/Chicago), PokerIQ-Production
PostgreSQL received a fast shutdown for its scheduled compute upgrade and
resumed accepting connections at 10:32:05 UTC (`pg_cron` started at 10:32:16
UTC). At ~10:31:54 UTC, eleven seconds before Postgres resumed, Alertmanager
attempted one webhook delivery (`DatabaseRepliesLost`) to
`https://smarter.poker/api/internal/alertmanager-page`, which returned HTTP 503
and incremented `alertmanager_notifications_failed_total{integration="webhook",reason="serverError"}`
from `0` to `1`. Twenty-five seconds later (10:32:25 UTC), Alertmanager's own
retry succeeded (`operational_alert_events` #455820), and every subsequent
alert delivered cleanly with zero additional failures.

Five minutes **after** the operational inbox had completely recovered (10:37:19
UTC), `PagerDeliveryFailing` fired anyway, emailed the owner's external
delivery-loss address (`"The operational inbox webhook has failed 1 delivery
attempt(s) in fifteen minutes"`), delivered its own firing payload through the
working webhook (#455835), and stayed stuck firing until 10:46:49 UTC.

## Root cause

`PagerDeliveryFailing` used
`sum(increase(alertmanager_notifications_failed_total{integration="webhook"}[15m])) > 0`
with `for: 5m` (and `CriticalEmailDeliveryFailing` used the identical pattern
for `integration="email"`). Because the `[15m]` range vector is three times
wider than `for: 5m`, a single transient failure kept the expression true for
15 straight minutes, mathematically defeating `for: 5m` and delaying recovery
by 15 minutes. In addition, the legacy `pager-sms` webhook route still carried
`group_interval: 5m` while `codex-inbox` used `group_interval: 1m`.

## Fix and hardening

- `infra/monitoring/alert-rules.yml`:
  - `PagerDeliveryFailing` (`for: 5m`) now requires `>= 2` failures in `[15m]`
    **and** active failure in `[4m]` (`4m < 5m`), preserving the 15-minute
    failure count in `{{ $value }}` while ensuring single blips and brief
    bursts never page and real outages still fire reliably and resolve within
    ~4 minutes of recovery.
  - `CriticalEmailDeliveryFailing` (`for: 7m`) now requires `>= 2` failures in
    `[15m]` **and** active failure in `[6m]` (`5m` email `group_interval` <
    `6m` < `7m`).
- `infra/monitoring/alertmanager.yml`: harmonized `pager-sms` `group_interval`
  from `5m` to `1m` (matching `codex-inbox`, which posts to the same
  `/api/internal/alertmanager-page` webhook) so a `page="sms"`-only outage stays
  continuously inside the `[4m]` window.
- `tests/monitoring/pager-delivery-failing.test.yml` (executed in CI by
  `scripts/ci/test-fleet-throughput.sh`): offline `promtool test rules` proof
  covering the Dec 13 single-failure reproduction, brief bursts, sustained
  webhook and email outages, and prompt post-recovery resolution.
- `tests/pager-delivery-requires-sustained-failure.law.test.ts`: pins the
  mathematical window-ordering invariants (`group_interval < recentWindow < for`)
  and CI test wiring against regression.
