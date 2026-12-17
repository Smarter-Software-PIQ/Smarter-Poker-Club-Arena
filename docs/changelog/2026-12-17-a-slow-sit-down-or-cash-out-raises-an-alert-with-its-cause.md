# A Slow Sit-Down Or Cash-Out Raises An Alert With Its Cause (2026-12-17)

## What Broke

From 2026-12-13, when PokerIQ-Production moved to 2XL and its disk was cut to 4,000 IOPS / 150 MiB/s, sitting down and cashing out got slow and nothing said so.

Read only from production on 2026-12-17:

- `pg_stat_statements` since its reset on Dec 13 10:32 UTC: `atomic_table_buyin` 1,954 calls, mean 2,251 ms, max 29,908 ms; `fn_cashout_seat_occupancy` 1,388 calls, mean 1,688 ms, max 29,785 ms; `fn_horse_fund_from_treasury` 8,165 calls, mean 293 ms, max 28,889 ms.
- Supabase edge logs (response origin time of each call), engine calls:

| Day | buy-in p50 / p95 | cash-out p50 / p95 | between-hands calls, worst 5-minute p95 |
| --- | --- | --- | --- |
| Dec 10 (4XL) | 372 / 910 ms | 209 / 1,028 ms | |
| Dec 11 (4XL) | 492 / 946 ms | 207 / 533 ms | |
| Dec 12 (4XL) | 269 / 706 ms | 195 / 836 ms | 340 ms |
| Dec 16 (2XL) | 725 / 3,691 ms | 357 / 10,096 ms | 697 ms |
| Dec 17 since the 16:55 UTC restore | 1,413 / 3,841 ms | 285 / 5,538 ms | |

A buy-in that took 30 seconds paged nobody. It surfaced only because a slow cash-out delayed the next deal.

## Why Nothing Alerted

No signal measured these operations by name. The engine's one database-call histogram, `poker_db_rpc_duration_ms`, puts `atomic_table_buyin` in the `wallet_seat` group with nine other functions and `fn_cashout_seat_occupancy` in `rpc_other` with everything unnamed, and its top bucket is 5,000 ms, so a 30 s call and a 6 s call look the same. No rule read it for seats. The database side has only averages (`pg_stat_statements`), and nothing read those either.

The Dec 16 numbers also show the cause was not "the database is slow": the between-hands calls stayed under 700 ms at p95 while cash-outs reached 10 s. The time was inside the seat functions.

## The Fix

- `server/src/observability/engineInstruments.ts`: every engine attempt of `atomic_table_buyin` (`buy_in`), `fn_horse_fund_from_treasury` (`horse_funding`) and `fn_cashout_seat_occupancy` / `fn_cashout_unfunded_seat_occupancy` / `atomic_table_cashout` (`cash_out`) is observed in a new always-on histogram `poker_seat_operation_duration_ms{operation}`, recorded at the one place every Supabase attempt is already timed (`recordDbRpcAttempt`), so no call site changes. Buckets 100 ms to 30 s with edges at the alert bounds.
- `infra/monitoring/alert-rules.yml` (postgres-health):
  - `SeatOperationSlowP95`: the 5-minute p95 of one operation over 3,000 ms, at least 3 attempts, for 5 minutes. Written twice so the alert carries its cause as a label: `cause="seat_function"` when the between-hands calls (`f06_lifecycle`, `hand_commit`) are at their usual speed (the Dec 16 case), `cause="database_wide"` when their p95 is over 1,000 ms too.
  - `SeatOperationNearTimeout`: one attempt past 10 s in 10 minutes, at once.
- The bounds come from the healthy days: on Dec 12, 258 five-minute windows of buy-ins had a median p95 of 577 ms, a 99th percentile of 2,165 ms and a maximum of 2,873 ms; cash-outs 312 / 2,524 / 2,955 ms; no call on Dec 10-12 took 5 s; the between-hands calls never passed 340 ms. The 16:55 UTC restore did not bring buy-ins back (median 5-minute p95 2,745 ms since), so it was not used as the healthy reference.
- Owners in `infra/monitoring/alert-owners.json`, runbook `docs/runbooks/seat-operation-latency.md`, and migration `20261217193300` classifies both alerts as `table_liveness` (warning) so they reach the Reliability Controller and the operations route like the hand-gap alerts, never `unclassified`. No owner page route; nothing new reaches Dan.

Human buy-ins call `atomic_table_buyin` from the browser, which the engine does not see. They run the same function the engine's horse buy-ins measure hundreds to thousands of times a day, and there are 5 to 31 of them a day, too few for a 5-minute p95 of their own.

## The Disk Capacity Warning (and PR #13574)

The warning that had been failing since Dec 13 is the daily Cost Watch line "reads plus writes peak 4,654 of 4,000 provisioned" (4,580, 4,314 and 4,132 on the next three days). It is a line in an email, never marked red, and no lane receives it. Open PR #13574 adds the detector that acts on the same condition (`fn_db_disk_wait_watch`, source `fn_ca_db_disk_wait_watch`, warning after ten minutes of iowait over 20% or reads or IOPS over 85% of provisioned).

One gap remained outside #13574's files: a `financial_alerts` row reaches the Reliability Controller through the financial-alerts and drift-incidents feeds, and no class rule named the new detector. Read from production: `reliability_classify('financial-alerts-updates', 'fn_ca_db_disk_wait_watch', ...)` = `money_integrity` (the priority-400 feed fallback, the misrouting 20261212215714 fixed for the hand-gap detector), and on the bare `financial-alerts` source = `unclassified`. Migration `20261217193921` classifies it as `database`, warning, not escalated, on every feed, and proves the money fallback still holds for real money detectors. It is inert until #13574's detector raises its first alert, so the install order does not matter.

## How It Is Pinned

- `server/src/observability/aSlowSeatOperationRaisesAnAlertWithItsCause.law.test.ts`: every seat function is timed under its operation; the histogram is on the always-on registry with edges at the bounds and a finite edge above them; both rules read it at the exported constants (`SEAT_OPERATION_P95_BOUND_MS`, `SEAT_OPERATION_NEAR_TIMEOUT_MS`, `HAND_PATH_SLOW_P95_MS`); both causes exist; every alert has an owner, a runbook that exists, a promtool fixture run by CI and a `table_liveness` class.
- `tests/monitoring/seat-operation-latency.test.yml` (promtool, in `scripts/ci/test-fleet-throughput.sh`): healthy stays quiet; a slow buy-in fires `seat_function` after 5 minutes; the same with slow between-hands calls fires `database_wide` only; under 3 calls stays quiet; one cash-out past 10 s fires the near-timeout.
- `tests/the-disk-wait-alert-is-a-database-incident.law.test.ts`: a database detector raising `financial_alerts` has its own class rule ahead of the money fallbacks.
- `scripts/ci/test-reliability-alert-classification-hardening.py` discovers both migrations and installs them on PostgreSQL; 100% of Prometheus alerts classify.

## Not Verified Yet

- The promtool fixture runs in CI only (no promtool in the lane's container).
- The live series appears after the next engine cutover carries this change; the first real firing or quiet evening is tonight's 7 to 11 PM Chicago peak.
- Why the seat functions themselves are slow (lock waits or disk reads inside them) is not fixed here; the alert now names it each time it happens.
