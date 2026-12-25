# A ruled Lightning pool is handed off, never drained (2026-12-18)

Dan, 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY".

## What happened (production, read-only, 2026-12-18)

PLO4 .25/.50 (705270cd) turned Lightning at 4:29 PM CST with 20 players and was at 14 by 4:35 PM. Read from `cash_cluster_events` (`pool_player_left` / `pool_player_joined`) and `lightning_pool_session` for 4:10-6:25 PM CST:

| game         | pool exits per 10 min | lowest pool per 10 min               | replacement wait (median / p90 / worst) | median sitting |
| ------------ | --------------------- | ------------------------------------ | --------------------------------------- | -------------- |
| PLO4 .25/.50 | 8-16                  | 10-14 (under 15 in 10 of 12 buckets) | 31 s / 84 s / 17 min                    | 11 min         |
| NLH 1/2      | 3-8                   | 14-16                                | 36 s / 74 s / 84 s                      | 18 min         |

Why each exit came (`cash_player_session.closed_reason`, same window): PLO 140 `vpip_evicted`, 11 `voluntary`, 2 `system`; NLH 62 `vpip_evicted`, 9 `voluntary`. Every one a Horse.

## Why it broke

1. **Departures were spaced per table, not per pool.** The rotator allows one end-of-shift exit per table per ninety-second cycle (`offDutyExitNow`). In a Lightning game every anchor is its own chair, so a whole shift could stand up out of one pool in one cycle. No rule compared a pool's count with its ruled floor.
2. **Replacements waited for the clock.** A vacated anchor was refilled only on the fleet's next thirty-second pass (and a pass that over-ran dropped the tick).
3. **Most exits are the pool's VPIP floor (25 % over 30 hands), not session ends.** Horses in both pools fold about three hands in four from non-blind seats; that is a strategy question, owned by the strategy lanes and reported to them. The floor is a game rule people and Horses meet alike, so this change does not hold it.

## How it is held now

- `HorseLightningHandoff.ts` (pure): while `fn_lightning_prime_time_targets` lists a game, a Horse's discretionary exit (end of shift, rest day, an ordinary session end or table change) is held if it would leave the pool under `min_players`, and a pool loses at most one discretionary exit every three minutes. Hard exits are never held: daily cap, two-cash-table ceiling / overlay call, stop-loss, a person waiting, roster or a switched-off game, and the VPIP floor (which never reaches this gate). Persons are not read.
- `HorseSessionRotator`: reads the rule once a minute through `HorseLightningPrimeRead.ts`; both discretionary doors ask the hand-off; a held exit is a deferral (`recordOffDutyDeferred`), retried next cycle once the fleet has seated the replacement.
- `atomicCashout` reports every committed vacate (`noteCashSeatVacated`); `HorseFleetManager.seatVacated` starts a seeding pass 1.5 s later (never within 8 s of the last pass start) for a table of a game in its window, or straight after the pass already running. Every admission rule, pace and budget of the pass is unchanged.
- One source: the floor and the target come only from `fn_lightning_prime_time_targets` (`min_players`, `target_players`). No migration.

Law: `server/src/services/aRuledLightningPoolIsHandedOffNotDrained.law.test.ts`; unit: `server/src/services/HorseLightningHandoff.test.ts`.

## Check it live

```sql
WITH ev AS (
  SELECT game_id, kind, at, cluster_epoch FROM cash_cluster_events
   WHERE game_id IN ('563279fc-c09a-48a6-b487-c4f34f289095','705270cd-03c2-40d9-8749-038f741a295c')
     AND kind IN ('pool_player_left','pool_player_joined') AND at > now() - interval '3 hours'),
run AS (SELECT *, sum(CASE WHEN kind = 'pool_player_joined' THEN 1 ELSE -1 END)
                   OVER (PARTITION BY game_id, cluster_epoch ORDER BY at, kind) AS pool FROM ev)
SELECT left(game_id::text, 8) g, date_bin('10 minutes', at, '2026-01-01') AT TIME ZONE 'America/Chicago' bucket,
       count(*) FILTER (WHERE kind = 'pool_player_left') lefts, min(pool) min_pool
  FROM run GROUP BY 1, 2 ORDER BY 1, 2;
```
