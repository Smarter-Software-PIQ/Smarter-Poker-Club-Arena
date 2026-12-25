# A Slow Tournament Hand Leaves Its Evidence (2026-12-17)

## What Players Saw

After the 2026-12-13 database move from 4XL to 2XL (64 GB to 32 GB of memory, disk cut to 4,000 IOPS / 150 MiB/s until it was restored on 2026-12-17), tournament tables showed "Unintended Delay Between Hands": the next hand sometimes started seconds late, after busts and seat moves in particular.

## Why We Could Not See It

Cash tables have written one `[CashNextHandStart.breach]` line per slow hand since 2026-11-10: the gap split into named stages (rest, roster read, hand allocation, manifest, time-bank reads), the parallel prepare branches and the completed hand's settlement spans. Tournament tables had nothing. The span that produces the line was created as `isTournamentTable() ? null : new CashNextHandSpan(...)`, so every tournament delay had to be rebuilt by hand from scattered engine logs, and a balancing park or a break could not be told apart from a slow database.

## The Fix

`server/src/engine/ServerTableEngineDealing.ts` now opens the same span on tournament tables, at the same completion stamp, and closes it at the same controller start. Tournament lines are written under `[TournamentNextHandStart.breach]` (`server/src/engine/CashDealGap.ts`) with:

- `mode: "tournament"` and the `tournamentId`;
- `stages` (a partition of `gapMs`), `prepareSpansMs` (load_seats and the other parallel branches) and `settlement` (the completed hand's settlement spans);
- `excluded` naming the wait the structure asked for: `balance_park` (seats moving, the balancer's move pause), `tournament_break`, `hand_for_hand`, `final_table_deal`, `maintenance_break`, `terminal_closeout`, `rebuy_pause` or `waiting_for_players`, and `legitimatePause: true` when one applies. Anything else over the 2 s limit is a real delay.

Tournament lines have their own per-process line budget (600 a minute), so a tournament burst can never silence cash evidence or the reverse. The cash line's shape and the cash-only `cashDealGap` metric on /health are unchanged. Observation only: no await, no database call, no change to when a hand deals. It ships with the normal 3-hourly certified cutover.

## Hardening

`server/src/engine/aSlowTournamentHandLeavesItsEvidence.law.test.ts` (registered in `docs/laws.d/a-slow-tournament-hand-leaves-its-evidence.md`) pins that a tournament table opens the span in tournament mode, that each legitimate pause is labelled from the pause owners at the gate, that a slow aborted tournament wait writes its line with the tournament id, that cash lines keep their exact shape, that the budgets are separate, and that the source can never gate the span back to cash only.
