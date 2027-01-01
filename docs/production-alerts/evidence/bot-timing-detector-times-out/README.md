# bot-timing-detector-times-out (second fix)

Alerts: 464540 and its recovery 464573 (December 27), 465880, 465907, 465943 and 465981 (December 30).
The first fix (`20261223151414`, rows 462627 and 463572) was marked verified on December 25.

All production reads below were read-only, on 2026-12-31 between 09:07Z and 09:15Z.

## Failed runs since that fix (`cron_execution_log`, `/cron/anti-cheat-bot-timing`)

Every one says `detect_bot_timing_v1: canceling statement due to statement timeout`.

| Day         | Failed runs (UTC)                 |
| ----------- | --------------------------------- |
| December 25 | 09:47                             |
| December 27 | 02:47, 03:47                      |
| December 30 | 04:47, 05:47, 07:47, 09:47, 11:47 |

## Why one busy hour fails several runs

`smarter_private.bot_timing_hours` has a row for every hour of December 30 except 03:00Z. That hour held 10,148 hands.
A cancelled run rolls back, so the hour stayed unread and later runs met it again.

| Read through `fn_bot_timing_read`                              | Hands       | Blocks from disk | Time  |
| -------------------------------------------------------------- | ----------- | ---------------- | ----- |
| 2026-12-31 07:00Z, whole hour                                  | 3,751       | 2,142            | 1.4 s |
| 2026-12-31 02:00Z, whole hour                                  | 9,820       | 6,694            | 5.0 s |
| 2026-12-30 03:20Z, ten minutes of the hour that was never read | not counted | 2,676            | 1.8 s |

Six slices like the last one take about 10.7 s (an estimate), more than the 10 s limit. An hour like that could not be read in
one run once it had left memory.

## After

`tests/bot-timing-reads-each-hand-once.law.test.ts`, 6 of 6 passed on PostgreSQL 16 in the session that wrote this.
On a simulated disk that needs one second per ten minutes of hands, the hour-based body is cancelled on both of its
runs. The new body returns on both and the second starts from what the first kept.

Not measured: the new function on production. It is installed only by the merge.
