# 20261224043100 was refused at its statement limit (2026-12-24)

Runs 51592026300 and 51592031691, 13:14Z to 13:15Z: `ERROR 57014`, inside `reconcile_stale_operational_alert_mirrors`,
which the file calls while it installs. The migrations behind it wait, including `20261224105002`, the terms fix.

Production timings, read-only, 13:16Z to 13:17Z, candidate rows found:

| Query | Before | After |
|---|---|---|
| resolved financial alerts | plan scans 165,008 resolved alerts to match 24 firing rows (not run) | 17 ms, 11 rows |
| resolved incidents | plan compares 7,469 incidents with each firing row through JSON (not run) | 48 ms, 101 rows |
| explicit twins | 3,771 ms, 234 rows | 361 ms, 234 rows |

The install loop reads its 4.5 s clock only between passes, so one slow pass could outrun the 8 s limit. A pass is now 200 rows, not 500.

Same result: on PostgreSQL 16 with 832 seeded rows, the old and new functions each resolved 413 rows, and every row's status and payload matched.
The seed covers every id shape of the three rewritten queries and near misses. The three queries that did not change had no seed rows.
