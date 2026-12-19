# Lightning prime time: peak, ramp and taper (2026-12-18)

Lane: lightning game-quality tuning. Migration `20261219005135_lightning_prime_time_peak_ramp_and_taper.sql`. Owner ruling: Dan 2026-12-17 20:49 Chicago, 15+ players on multiple tables for NLH 1/2 and PLO4 .25/.50 Lightning from 5 PM to 11 PM CST daily.

## Measured (production, read-only, 2026-12-18 CST)

|                                             | NLH 1/2 (563279fc)         | PLO4 .25/.50 (705270cd) |
| ------------------------------------------- | -------------------------- | ----------------------- |
| idle_to_match p95, median minute, 4-6:30 PM | 6.5-8.5 s at 16-18 players | 4.8-5.0 s at 15-17      |
| minutes an hour over the 5 s ceiling        | 24-52                      | 11-24                   |
| pool, 5-6:40 PM                             | 15-18 (target 18)          | 14-16                   |

Ramp from 15:30 today: NLH went 1 -> 8 players by 16:11 one paced Horse at a time, then 8 -> 17 between 16:11 and 16:16 once `20261218170931` was installed, with the engine that does NOT carry #13695 serving (7f6294f9). The fill takes minutes either way.

## Why it broke

- One pool size all evening (18) whatever the traffic, and a pool that sits below it: below 18 a folder waits for four others to come free. The NLH half of the tail is a separate engine bug (a horse's top-up asked while it was already in its next hand), fixed in "a Lightning horse tops up only at its own boundary".
- The ramp alert was a second constant ("30 minutes before the window") beside the row's `ramp_minutes`. Any shorter ramp would have paged in its first minute.
- 23:00 was a cliff: the game's tables went back under the Horse-only cap (so one could be chosen to yield with hands running), every exit the refill lane holds in prime time was let go in the same minute, and the pool target dropped 18 -> 12.

## What it does now

All numbers stay on `public.cash_lightning_prime_time`; only `fn_lightning_prime_time_state` reads them into an answer, and every reader reads that answer.

- Peak: `peak_starts_local` 19:00, `peak_ends_local` 22:00, `peak_target_players` 22 on both ruled rows. A CHECK keeps a peak inside the window, at or above `target_players` and at most 24 (the matcher deals four-handed tables only while the pool is at most 24).
- Ramp: `ramp_minutes` 90 -> 30 (from 16:30). The ramp alert fires from 15 minutes into the row's ramp (16:45).
- Taper: `taper_minutes` 30. 23:00-23:30 the game is TAPERING: listed by `fn_lightning_prime_time_targets` with a target and floor stepping down one player every five minutes (18 -> 13), its tables stay off the Horse-only cap (`fn_lightning_prime_time_table`), and it is not `active`, so demand, the ON line and the floor check return to normal at 23:00 as before. Nobody is removed: the fleet only raises seat targets, and a Horse leaves between hands.

## How it is held

- `tests/lightning-prime-time-peak-ramp-and-taper.law.test.ts`: the rows, the 24 cap, every reader reading the state, the taper not active, the ramp alert derived from `ramp_minutes` (no fixed offset), no Horse flag, pins and post-images on the live-proof line, a proof that reads fixed instants.
- CI evening rehearsal (`scripts/ci/sql/lightning-prime-time-evening.sql`): plays the peak and the taper and moves "after the window" to the end of the taper.
- CHECK constraints refuse a peak outside the window, below the window target or above 24, a partial peak, and a taper past midnight or over 60 minutes.
- Every redefined function keeps production's grants (REVOKE from PUBLIC/anon/authenticated, EXECUTE to service_role) and runs once in a `-- @probe-for:` block before COMMIT (fixed instants; an unruled game is never in prime time; on production's rows 22 at 20:00, taper at 23:10, ramp opening at 16:30).
- Rehearsed on PostgreSQL 17 with production's exact pre-images (all five md5s matched): APPLY_RC 0, live-proof TRUE, ACLs identical to production's, the day traced minute by minute, the check's ramp alert silent at ramp+10 min and raised at ramp+20 min with 3 players, closed with 12 on 2 tables, and nothing recorded in the taper.

Installs: the first merge window after merge (aimed at 10:10 PM CST 2026-12-18); the first evening it shapes is 2026-12-19 (ramp 16:30, peak 19:00-22:00, taper 23:00-23:30). If it installs before 23:00 tonight, tonight's 22:00-23:00 holds 18 and tonight's 23:00 close tapers.
