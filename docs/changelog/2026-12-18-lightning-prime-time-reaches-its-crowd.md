# Lightning prime time reaches its crowd (2026-12-18)

Dan, 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY, THEY HAVEN'T BEEN RUNNING AND ABSOLULTY MUST BE WITH MULTIPLE TABLES RUNNING FOR BOTH GAMES. MAKE SURE THAT IS A STANDARD AND FULLY IMPLEMENTED."

The same night: "HOW ARE LIGHTNING GAMES STARTING WITH ONLY 5 PLAYERS AT THE TABLE ANYWAYS?!" (#13648).

2026-12-18 08:15 Chicago, handing the work on: "YOU OWN THIS CODE BASE AND ANY AND ALL DECISIONS AND CHOICES INSIDE OF IT ... FIGURE OUT WHY IT BROKE AND HOW. THEN HARDEN EACH AND EVERY ONE OF THE ISSUES THAT YOU FIXED SO THEY CAN'T BREAK OR REGRESS AGAIN!"

## What was wrong (production, read-only, 2026-12-18 08:15 Chicago)

Prime time (#13646, `20261218031113`) installed at 04:16 and the crowd switch (#13648, reissued as `20261218102917`) at 04:29. Each was correct alone. Together they could not meet the ruling:

- Prime time was written and proven while both ruled games carried the creator's 5 / 4 conversion stamp: the first table converted and the pool opened rings two and three. The crowd switch removed the stamp, so NLH 1/2 and PLO4 .25/.50 Lightning now convert at the specification's 18 and stand down at 12. Read live: both `on 18 / off 12`; PLO4 .25/.50 one table of six Horses in must-move.
- Eighteen before conversion is three must-move tables. `fn_cash_hourly_feeder_admissible`, the must-move door for a second table, was the one Horse cash door prime time did not teach: it refused a Horse-only second table at the hourly cap and behind every other game's first table.
- Eighteen seated of an eighteen-player target is an exact match on every chair. One Horse sitting out and the live-eligible count never reaches the line.
- The fleet (`HorseUnionCashPlan` `LIGHTNING_SEEDED_POOL_PLAYERS`) stopped every seeded game at two rings, twelve. Past twelve only a table's own vibe target asked for anyone. #13646 states "the engine is not the gate"; for the first six players that was true, for players thirteen to eighteen it was not.
- The floor alert would first have fired at 17:15, after the evening had already started without the games.

## Fix

Database, `20261218142726` (functions only; no table DDL, no hot lock, no money path):

- `fn_cash_cluster_lightning_thresholds`: inside a ruled game's window and ramp the ON line is the ruled floor (`min_players`, 15) when that is below the game's ON line, above its OFF line and above one table. The owner's floor is the crowd for that game. The specification (`fn_cash_cluster_lightning_thresholds_probe`, six-max 18 / 12), the OFF line and every unruled game are untouched; outside the window a ruled game answers 18 again. The answer carries `prime_time` and `spec_on`.
- `fn_cash_hourly_feeder_admissible`: a game whose pool needs its ring (`fn_ca_lightning_pool_needs_ring`) opens its next must-move table, exactly as the pool door and both seat doors already answered.
- `fn_ca_lightning_pool_needs_ring`: before conversion the need stops at target plus one ring (24).
- `fn_lightning_prime_time_targets()`: the games in prime time now and the pool each must hold.
- `fn_lightning_prime_time_check`: three checks with their own alert keys. `prime_time_config` at every run and any hour (game missing or off, Lightning off, OFF line at or above the floor): the read that would have paged at 04:31. `prime_time_ramp` from 30 minutes before the window (two rings on two live tables). `prime_time_floor` from 15 minutes in, as before. A healthy read closes its own alert; before, one open alert silenced every later evening.

Engine:

- `HorseFleetManager` reads `fn_lightning_prime_time_targets` once a minute (a failed read keeps the last answer ten minutes) and `lightningPoolTargetFor` raises a ruled game's starter target from two rings to the ruled pool. Unruled seeded games, the 70-90 s arrival pace, the seat ceiling and every admission rule are unchanged. Before the function exists, or outside prime time, the map is empty and nothing changes.

## How the evening runs

15:30 ramp: demand on, rings needed. Table one fills, the buyer probe opens table two and three through the must-move door, the fleet fills to 18. At 15 live-eligible players the game converts to Lightning; the pool holds 18. 23:00: the window ends; with nobody at it the pool stands down as on any other night.

## Check it live

```sql
SELECT name, public.fn_cash_cluster_lightning_thresholds(id) FROM public.cash_games
 WHERE id IN (SELECT game_id FROM public.cash_lightning_prime_time);
SELECT * FROM public.fn_lightning_prime_time_targets();
SELECT checked_at AT TIME ZONE 'America/Chicago', game_id, in_window, cluster_mode, players, live_tables, ok
  FROM public.cash_lightning_prime_time_checks ORDER BY checked_at DESC LIMIT 10;
```

Law: `tests/lightning-prime-time-reaches-its-crowd.law.test.ts`; fleet: `server/src/services/aRuledLightningGameFillsToItsPrimeTarget.test.ts`.
