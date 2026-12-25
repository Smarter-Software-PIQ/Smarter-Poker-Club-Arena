# Lightning prime time, and a Lightning game has no bomb pots (2026-12-18)

Dan, 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY, THEY HAVEN'T BEEN RUNNING AND ABSOLULTY MUST BE WITH MULTIPLE TABLES RUNNING FOR BOTH GAMES. MAKE SURE THAT IS A STANDARD AND FULLY IMPLEMENTED."

20:56: "ALSO LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE TABLE AND FROM THE GAME FUNCTIONALITY" (screenshot: NLH 0.50/1 Lightning, "Bomb Pot In 24:26", "1 More Player Until Lightning Games Start").

## What was wrong (production, read-only, 2026-12-18 02:50 UTC = 20:50 Chicago)

- 9 Lightning games enabled; 8 dormant with nobody seated. PLO4 .25/.50 held one table of 6 Horses and never converted.
- The engine already lets Horses start these games (`HorseUnionCashPlan` `LIGHTNING_HORSE_SEEDED`). The database refused them:
  - `fn_cash_cluster_human_demand` (20261203195013) is both the ON gate and the OFF gate: no person, no Lightning.
  - `fn_ca_horse_lightning_pool_room` (20261206000259) sizes a pool with nobody in it to 12, never 15.
  - `fn_ca_lightning_pool_needs_ring`, the cap bypass every Horse cash door reads, needs a person, so Horse-only Lightning tables competed inside the Horse-only cap (6 tables at 18:00-21:59) and were drained as excess.
- Bombs: every Lightning game's ruleset carried `bombs.enabled = true, timed_30m`. `fn_cash_game_floor_from_template` re-stamps `bombs` from the template on every write and the madness template (the Lightning format) defaults bombs on; the tick projects it onto every table.

## Fix (20261218031113, functions and two new tables; no live-table DDL)

- `public.cash_lightning_prime_time`: the ruling as data. NLH 1/2 Lightning and PLO4 .25/.50 Lightning (the most played No Limit and PLO Lightning games, 16 and 35 human tables in 30 days), 17:00-23:00 America/Chicago, 90-minute ramp, min 15 players, pool target 18 (three six-max rings). Changing the games or the hours is a one-row change.
- Inside the window and ramp a ruled game has demand, needs its rings in must-move and pending-on as well as Lightning, is never full below 18, and its tables are not counted against the Horse-only cap (so never drained). Outside it, every function answers exactly as before.
- `fn_cash_game_floor_from_template`: a `lightning_enabled` game's `bombs.enabled` is false. Existing Lightning games re-stamped and their open tables re-projected through `fn_cash_apply_ruleset`. Classic games keep their bombs.
- `fn_lightning_prime_time_check` (cron `lightning-prime-time-check-5m`): logs every 5 minutes into `cash_lightning_prime_time_checks` and raises a critical lightning alert from 17:15 whenever a ruled game has fewer than 15 players or 2 live tables.
- Not touched: `fn_lightning_horse_admit_paced` (Horses still arrive one at a time, 70-90 s) and the 2-4 minute fresh-table Horse spacing, which is why the ramp is 90 minutes.

## Check it live

```sql
SELECT checked_at AT TIME ZONE 'America/Chicago', game_id, cluster_mode, players, people, live_tables, ok
  FROM public.cash_lightning_prime_time_checks ORDER BY checked_at DESC LIMIT 10;
SELECT name FROM public.cash_games WHERE lightning_enabled AND ruleset_snapshot #>> '{bombs,enabled}' = 'true';  -- none
```
