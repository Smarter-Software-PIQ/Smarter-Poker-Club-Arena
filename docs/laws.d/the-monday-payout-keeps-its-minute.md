# tests/the-monday-payout-keeps-its-minute.law.test.ts

The weekly payout runner ticks every minute of Monday and Tuesday and each preparation shard in at least 44 minutes of every Monday hour, because the runner pays one unit a tick. No weekly pg_cron command that sets session options first may send notices to the scheduler: that freezes every other job until it ends (proved on a real pg_cron by `scripts/ci/test-weekly-cron-cadence-and-freeze.py`).
