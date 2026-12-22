# tests/prime-time-cron-stagger.law.test.ts

Pins that `20261222055500_stagger_daily_tourney_payout_sweep_off_prime_time.sql` moves `tourney_payout_sweep_detect_daily` off the `02:31 UTC` Prime Time peak (`31 2 * * *`, 16.6 s I/O right after Prime Time Free Buy launches on top of Nightly 35K) to off-peak `11 6 * * *` (06:11 UTC) with a `cron.alter_job` guard and `@live-proof` assertion.
