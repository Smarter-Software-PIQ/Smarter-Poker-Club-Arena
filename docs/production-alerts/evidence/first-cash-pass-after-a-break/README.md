# first-cash-pass-after-a-break

Read from production on 2026-12-25, 01:10Z to 01:20Z. Nothing was written.

## The cancelled passes

Database log, sqlstate `57014`, context `fn_cash_hourly_feeder_admissible
statement 1`, called by `fn_cash_clusters_tick_all_uncapped`:

| break             | cancelled at         |
| ----------------- | -------------------- |
| 2026-12-24 04:00Z | 04:10:40Z, 04:10:50Z |
| 07:00Z            | 07:05:11Z, 07:05:21Z |
| 10:00Z            | 10:05:08Z            |
| 16:00Z            | 16:05:10Z            |
| 19:00Z            | 19:05:11Z            |
| 22:00Z            | 22:10:41Z            |
| 2026-12-25 01:00Z | 01:10:46Z            |

The gateway log shows no other failed pass in those 24 hours. After the 13:00Z
break no pass was cancelled, but one direct call to the function took 8.1 s.

## The function, called on its own, around the 01:00Z break

| half minute              | calls | median | slowest |
| ------------------------ | ----- | ------ | ------- |
| 00:57:30Z                | 1     | 0.13 s | 0.13 s  |
| 01:10:30Z (play resumes) | 4     | 4.74 s | 4.74 s  |
| 01:11:00Z                | 4     | 0.12 s | 0.13 s  |

The first fleet heartbeat after the break was written at 01:11:00Z. The one
before it was at 00:58:01Z.

## The read, on production

`EXPLAIN (ANALYZE, BUFFERS)` with the cutoff set where no row can pass, which is
what the function meets after a break. The pages were already in memory:

| form                                          | rows read | pages  | time   |
| --------------------------------------------- | --------- | ------ | ------ |
| age test as a filter under the LIMIT (before) | 83,593    | 68,558 | 114 ms |
| newest row first, age test after (fix)        | 1         | 4      | 0.1 ms |

The function is asked once per game that might open a table, so one pass pays
this several times. How much of the 4.7 s was reading from disk was not measured.

## The other readers of the table

Five functions read `ca_horse_fleet_heartbeat`. No other one puts a
`clock_timestamp()` filter under a LIMIT.

## The new alert

`cash_cluster_events` holds no `controller_tick_error` row for an enabled game
in the 30 hours before 01:16Z, so a single error after a break means a lost
pass.

## Rows

This closes no stored alert by itself. It explains the statement timeouts on
`fn_cash_clusters_tick_all_uncapped` that the 2026-12-24 07:04Z run recorded
beside 463533 (`DatabaseRepliesLost`) without a cause. Whether it caused that
alert, or 463795 at 01:11Z, is not proved: the kind of each lost reply is only
on the engine.
