# 2026-12-19 — Daily .50/1.00 Hold'em & PLO4 Lightning (10:00 AM – 1:00 AM Chicago, 12–18 Players)

Owner ruling (Dan, 2026-12-19 13:26 Chicago): NLH .50/1.00 Lightning and PLO4 .50/1.00 Lightning must run with 12–18 players daily from 10:00 AM to 1:00 AM America/Chicago every day of the week, with at least one table of each running throughout the day.

## Cause

- `public.cash_lightning_prime_time` only held two Dec 18 rows (`NLH 1/2` `563279fc` and `PLO4 .25/.50` `705270cd`) scheduled `17:00–23:00` Chicago. Neither `.50/1.00` game was ruled, and outside `16:30–23:30` every Horse-only Lightning game stood down (`fn_cash_cluster_human_demand`), leaving 0 Lightning games running at 1:27 PM CST.
- Table constraints on `cash_lightning_prime_time` (`ends_local > starts_local`) and four SQL readers (`fn_lightning_prime_time_state`, `fn_lightning_prime_time_check`, `fn_lightning_prime_time_running_games`, `fn_lightning_prime_time_evening_report`) assumed a same-day window and rejected or miscomputed midnight-crossing windows (`10:00–01:00`).
- Cron `lightning-prime-time-live-alert-5m` ran only `21-23` UTC (5 PM Chicago), and `LightningPrimeTimeBanner.tsx` hardcoded `"Daily 5 PM Alert"`.

## Changes

- **Migration `20261219193500_lightning_daily_half_one_ten_am_to_one_am.sql`**:
  - Updates `cash_lightning_prime_time` constraints (two-phase `NOT VALID` + `VALIDATE`) to support both same-day and overnight windows while enforcing non-empty, non-overlapping `ramp + window + taper < 24h` and the thin-pool peak cap (`<= 24`).
  - Replaces the Dec 18 placeholder rows with `NLH .50/1 Lightning` (`57ca90e4-815e-4081-a5d2-1f10522d95c7`) and `PLO4 .50/1 Lightning` (`f26f6efa-2470-49e7-8e96-6128f4d0cdb5`), `10:00–01:00` `America/Chicago`, `ramp_minutes = 30` (09:30), `min_players = 14`, `target_players = 18`, `taper_minutes = 30` (01:00–01:30), closing any stale alerts on the retired game IDs.
  - Updates `fn_lightning_prime_time_state`, `fn_lightning_prime_time_check`, `fn_lightning_prime_time_running_games`, and `fn_lightning_prime_time_evening_report` for midnight-crossing windows with md5-pinned pre-images, preserved grants, bomb-pot check intact, and zero Horse flags in `fn_lightning_*`.
  - Widens `lightning-prime-time-live-alert-5m` via `cron.alter_job` to `*/5 14-17,21-23 * * *` (covering 09:55–10:30 Chicago in both CST and CDT) and updates `docs/attestation/cron-roster.tsv`.
- **Client**: `src/components/lobby/LightningPrimeTimeBanner.tsx` updates `"Daily 5 PM Alert"` to `"Daily Lightning Alert"`.
- **Verification**: `scripts/ci/sql/lightning-prime-time-evening.sql` adds overnight post-midnight checks; law test `tests/lightning-daily-half-one-ten-am-to-one-am.law.test.ts` pins all invariants; `docs/runbooks/lightning-prime-time.md` updated.
