# 2026-12-18 - satellites into the daily 100 chip mystery bounty

Owner, 12:44 PM Chicago: satellites "like the Nightly 35K" into the new 100 chip
daily event, satellites for the Sunday 200 as well, and "these are the only 3
tournaments that should have satellites running for them".

- Two new daily series into the 9:00 PM event, 15 chips, one seat guaranteed,
  twelve starts a day from 6:45 AM to 10:45 PM; the last before it is 6:15 PM.
- The Sunday 200 Deep Stack already had four feeders a day. Unchanged.
- No other Midway event has an active satellite. The migration checks it, and
  `tests/midway-satellites-feed-three-events.law.test.ts` makes every later
  catalog migration check it too.

Migration: `20261218184808_satellites_run_into_the_daily_100_chip_mystery_bounty.sql`.
