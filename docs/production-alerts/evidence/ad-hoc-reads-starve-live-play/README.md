# ad-hoc-reads-starve-live-play (alerts 463633 to 463638, 463640, 463648)

All times 2026-12-24 UTC.

**The reads** (`postgres_logs`, statements over 20 s, role `postgres`)

| started about  | ran                                | through              | read                                                           |
| -------------- | ---------------------------------- | -------------------- | -------------------------------------------------------------- |
| 14:44:37       | 217.6 s, own limit 300 s           | pooler               | `hand_history`, weekly PLO6 counts since October 15: 5,307 MiB |
| 14:48:37       | 182.9 s, own limit 300 s           | pooler               | `hand_history`, daily PLO6 counts: 7,070 MiB                   |
| 14:44 to 14:51 | six of 25 to 69 s, own limit 170 s | pooler, two sessions | `hand_history`, hand export                                    |
| 14:50 to 14:52 | 37 s and 40 s                      | management API       | `hand_history`, hand export                                    |

**The disk** (`smarter_private.db_disk_wait_ticks`; 6,000 IOPS provisioned, limit 20% waiting)

| reading | IOPS  | CPU waiting on disk |
| ------- | ----- | ------------------- |
| 14:40   | 1,237 | 5.4%                |
| 14:45   | 3,080 | 23.5%               |
| 14:51   | 6,136 | 54.1%               |
| 14:56   | 3,647 | 20.2%               |
| 15:01   | 889   | 4.2%                |

**What it did to play**

- Tournament purchases averaged 1,681 ms (84 calls to the reading at 14:51). Earlier investigations measured 140 to
  160 ms. Four Horses missed the add-on that closed at 14:47:34 (463633).
- Satellite `6a7852c3` dealt no hand for 189 s from about 14:47:40 (463634 to 463636).
- 21 scheduled jobs failed; most say `job startup timeout` (463648). `critical-pager` answered HTTP 500 (463637).

The timing and the slowdown fit one cause. They do not prove that no Horse would have missed the add-on otherwise:
`addon-break-lane-too-slow` is a separate open incident.

**It recurs.** 66 of 1,390 readings from December 20 to 24 breached. The disk alerts of December 20, 21, 22 and 24 name
an ad-hoc `hand_history` read as the biggest reader. `cron-startup-timeout-bursts` (December 22) had found
the same association and left the choice of fix open.

**The threshold.** Backends waiting on a table read, sampled 60 times over about 25 s in ordinary play at about 15:20:
0 (41 times), 1 (17), 2 (2). The alert at 14:51 counted 12. The guard uses 5, not counting the readers themselves.

**The guard's cost.** Its session query took 1.4 ms on production (`EXPLAIN ANALYZE`, read-only). The existing five
second lock sentinel started 10 to 12 times in every minute of the incident and never failed, so a job on that kind of
schedule does run when the disk is this busy.

**Proof.** `scripts/ci/test-bulk-read-gives-way-postgres.py`, PostgreSQL 16 here. The law
test runs it in the required `Client Unit Tests (vitest)` check. It shows the read
surviving before the migration and cancelled after it.
