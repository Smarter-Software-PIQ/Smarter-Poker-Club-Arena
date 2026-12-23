# A game Horses start fills without the engine pacing it (2026-12-18)

Dan, 2026-12-18 11:01 Chicago: "When a game is "first started" it can be created with up to 15 horses, the 2-4 minute rule is only in place when a human starts a game, and horses start... change that law and logic now."

This is the engine half. The database half is migration `20261218170931` (PR #13684): `fn_cash_horse_start_unpaced` drops the seat door's arrival clocks for a Horse-started game and `fn_cash_hourly_table_admissions` offers the fleet the whole table. Until that migration is installed this change has no visible effect, because the database still offers one chair per table.

## What the engine did

Even with the door open, `HorseFleetManager`'s seeding walk paced a new game on its own:

- the 1-2 per cycle trickle on a sparse non-Hold'em/PLO table ("A FULL TABLE FILLS IN ONE GO; A SPARSE ONE STILL TRICKLES");
- one Horse a cycle on a second table of a game past its first two ("A SECOND TABLE FILLS ONE PLAYER AT A TIME", owner request 2026-11-07);
- the 40-75 s first-Horse hold (`new_table_human_join_delay`) and the 25-45 s opening stagger (`newTableSubsequentHorseRemainingMs`, 2026-12-13);
- one new (empty) table a cycle across the whole floor (`hourlyAutonomousStarted`), the engine's copy of the database floor clock that `20261218170931` drops for a Horse-started game.

At 30 s a cycle that is several minutes for fifteen Horses.

## What it does now

- One pure rule, `server/src/services/HorseStartedGamePace.ts`: a game (every open table of its cluster, or the table alone) is Horse-started while no person is seated at any of its tables, none of them is in the departure dwell (`withinHumanDepartureDwellFor`), no person holds a notified waiting-list chair, and fewer than `HORSE_START_UNPACED_LIMIT` (15) Horses are seated. Anything unreadable is answered as paced.
- The walk builds one census per game before it seats, gates the floor's one start a cycle, the first-Horse hold and the opening stagger on it (a Horse-started start is neither held by nor counted toward the one start a cycle), and after every pace lifts the table back to its need up to the fifteen (`horseStartPacedSeats`). Each Horse it seats is counted at once, so the sixteenth is paced in the same cycle.
- Unchanged: the seat target, policy caps, seat ceiling, schedules, bankroll, roster, the fleet-wide budget, the database door, and `MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE` (one Horse a cycle beside a seated person). With a person at the game, or from the sixteenth Horse, every pace applies exactly as before.

Superseded for Horse-started games only: the one-player-at-a-time second table (2026-11-07) and the opening stagger (2026-12-13); both now apply only to a game a person is at.

## Why it broke and how it is held

The owner's rule was moved at the database door, but the engine carried its own copies of the same pacing, written as unconditional caps in the walk, so changing the law in one place left it enforced in the other. The rule now lives in one function that both the census and every pace read; `server/src/services/aHorseStartedGameFillsWithoutEnginePacing.law.test.ts` fails the build if a pace is unwired, the lift is moved after a cap that still binds it, this cycle's Horses stop being counted, or the fifteen drifts from `fn_cash_horse_start_limit`. Behaviour: `server/src/services/HorseStartedGamePace.test.ts`.

Engine change: rides the next certified three-hourly cutover.
