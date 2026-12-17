# The Database Disk Wait Names Its Cause (2026-12-17)

## What Players Saw

From 2026-12-13, the day PokerIQ-Production moved from 4XL to 2XL (64 GB to 32 GB of memory) and the disk was cut to 4,000 IOPS / 150 MiB/s, cash and tournament tables showed "Unintended Delay Between Hands", worst in the evenings.

## Why It Broke, And Why Nobody Saw It Coming

Half the memory meant half the page cache. Reads that came out of memory on 4XL came off the disk on 2XL, and the disk had been cut at the same time. The evidence was already being recorded every five minutes in `smarter_private.infra_metric_samples`, but only a daily summary read it. Re-reading the samples per Chicago day, five minute intervals in which the CPU spent more than 20% of its time waiting on the disk:

| Day               | Tier | Intervals over 20% iowait | Peak read MiB/s |
| ----------------- | ---- | ------------------------- | --------------- |
| Dec 10            | 4XL  | 3                         | 105             |
| Dec 11            | 4XL  | 0                         | 231             |
| Dec 12            | 4XL  | 5                         | 284             |
| Dec 13            | 2XL  | 27                        | 300             |
| Dec 14            | 2XL  | 60                        | 149 (cap 150)   |
| Dec 15            | 2XL  | 94                        | 151 (cap 150)   |
| Dec 16            | 2XL  | 51                        | 147 (cap 150)   |
| Dec 17 (to 12:35) | 2XL  | 36                        | 212             |

The disk was saturated for hours each day, and the cause was found by hand days later.

## The Fix

Migration `20261217184427_the_database_disk_wait_names_its_cause` adds `smarter_private.fn_db_disk_wait_watch`, which `record_infra_metrics_sample` runs once for every new sample the Ops Mac heartbeat already sends (no new cron job, no new service, no cost):

- For each five minute interval: CPU waiting on disk (% of all CPU time), disk reads in MiB/s, read and write IOPS, against the provisioned disk the samples carry from the Supabase Management API.
- An interval breaches on iowait over 20%, reads over 85% of provisioned throughput, or IOPS over 85% of provisioned IOPS. Two breaching intervals in a row (ten minutes) raise one `warning` row in `financial_alerts` (source `fn_ca_db_disk_wait_watch`) whose message names the cause and the biggest reader, with the top eight statements by `shared_blks_read` since the last tick in its context (pg_stat_statements counters are snapshotted each tick into `smarter_private.db_io_statement_snapshot` and diffed; statement text is read only when raising).
- Ten quiet minutes resolve it. Every tick is kept 35 days in `smarter_private.db_disk_wait_ticks`.

It reaches the operations path (operational alert intake and the Reliability Controller) exactly like `fn_ca_hand_gap_watch`. It is a warning and has no owner page route, so it never reaches Dan directly: his Dec 10 rule is that only real money-integrity problems do.

## Hardening

- `tests/the-database-disk-wait-names-its-cause.law.test.ts` pins the limits, the provisioned disk read from the samples, text reads only when raising, that no migration can route the source to the owner page, and that the sample writer can never lose a sample to the watch.
- `scripts/ci/test-disk-wait-watch-postgres.py` proves it natively (PostgreSQL with pg_stat_statements): quiet, one breach, sustained breach with the real top reader named, no duplicate, resolve, counter reset, missing provisioned disk, writer shape and failure isolation. It runs in the required accounting job.
