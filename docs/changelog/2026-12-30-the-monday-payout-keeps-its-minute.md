# The Monday Payout Keeps Its Minute

Migration 20261230232840. Schedules and command fronts of existing pg_cron jobs only: no job added or removed, no function, table, balance or grant touched.

## What Was Wrong

- **Cadence.** The payout runner pays one unit a tick. On December 28 it ran every minute: 10 books, 4:06 to 4:35 AM Chicago. On December 29 it and the four preparation shards were cut to one tick in four to stay under 26 job starts a minute. No Monday had run on that yet. With the January 4 plan as it stood on December 30 (the union and 23 clubs) the union's players would have been paid near 7:20 AM, and preparation as long as December 28's would have ended after 4:00 AM.
- **Freeze.** The `job startup timeout` failures of December 28, 2:12 to 2:48 AM, were read as too many jobs at once. At most 24 of 32 slots were in use. pg_cron is one process: when a command of two statements sends a NOTICE, it collects the first result and then blocks until the last one arrives. Jobs 272 and 564 froze it 17 times, up to 261 seconds.

## What Changed

- The runner is back to every minute on Monday and Tuesday. The shards run in 59, 54, 50 and 44 minutes of each Monday hour, the most that fits under the unchanged ceiling (busiest minute: 25).
- Seven weekly commands set `client_min_messages` to `error` for their own connection before anything else.

## Proof

- `scripts/ci/test-weekly-cron-cadence-and-freeze.py`, on a real pg_cron: 8.0 s without a start before, 1.0 s after.
- `scripts/ci/test-rakeback-cascade-real-runner-postgres.py --payout-monday 2027-01-04`: the week that crosses New Year, through the real preparation, runner and receipts, 55 cases.
