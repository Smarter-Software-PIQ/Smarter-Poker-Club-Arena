# A Moved Player Plays The Next Hand (2026-12-22)

Follows `2026-12-22-a-breaking-table-is-moved-at-its-own-boundary.md`. That change moves a parked breaking table inside the running sweep. This one removes the other waits a moved player met, all read from Nightly 35K `18f7c294` (862 moved players).

## Baseline, With The Platform's Own Schedule

`scripts/sql/moved-player-wait.sql`, before either change:

| Engine build | Move        | Players | Table left late, p50 / p90 | Last hand to next hand, p50 / p90 | Players who missed a hand |
| ------------ | ----------- | ------- | -------------------------- | --------------------------------- | ------------------------- |
| bba44b81     | Break       | 458     | 3.2 s / 14.9 s             | 38.6 s / 95.2 s                   | 44                        |
| bba44b81     | Single seat | 217     | 1.1 s early / 1.0 s        | 29.7 s / 106.1 s                  | 25                        |
| 832e1450     | Break       | 132     | 0.1 s / 0.9 s              | 31.4 s / 65.6 s                   | 17                        |
| 832e1450     | Single seat | 31      | 1.4 s early / 1.3 s early  | 23.2 s / 82.1 s                   | 2                         |

The previous changelog's lateness subtracted only the recorded hold and rest, which counts a showdown's planned reading time as delay. This script uses the schedule `fn_ca_hand_gap_unintended_delay` uses. Most of the wait between hands is the new table's own hand in progress; the causes below are what was added to it.

## Why Each One Happened, And What Changed

1. **An arrival missed a hand that had not started (43 players).** The last look before a deal was written for must-move cash games on 2026-10-24 and returned false for every tournament table; a law pinned it. The roster pre-warmed 650 ms before the end of the hold was also older than the arrival, and the marker that would have shown it was taken after that read. Tournament tables now take the look (at most twice a hand) and an outdated pre-warmed roster is read again.
2. **Nobody told the new table a player was coming.** A move is one 225 ms round trip and a break sends its players one after another. The mover now announces every arrival first; the new table waits for it, at most 600 ms a hand, inside the rest it already takes. Every announcement ends with its answer or expires in 5 s.
3. **The chair was judged by the wrong rule (48 players).** Dan's 2026-11-11 ruling stands: dealt in at once, except in the chair the button is about to land on. The deal finds that chair by the dead-button rule; the balancer walked the button over occupied seats. Both now use `deadButtonPositions`.
4. **Equal tables were not compared by their next deal.** Among equally full destinations the player goes to the one whose hand is oldest or already over. An even field is never traded for it, and short tables still fill the fullest table first.
5. **A player just moved could be moved again first (7 players).** They now go last.
6. **A break was planned only after it parked, one read behind another.** Its three reads go together, at the moment its last hand completes. The database still judges every seat; if the board moved, it refuses, nothing changes, and the same pass reads again.
7. **A rebuy held a table that had parked to break.** The rebuy step waits up to 1 s for a purchase and shortened that to 350 ms only for single-seat sources already parked when it began. Breaks count now, and a table that parks during the wait shortens it at once. No rebuy decision, price or deadline changed.

## Measuring It

`poker_tournament_moved_player_wait_ms` and `poker_tournament_moved_player_hands_missed_total{reason}` on the engine's `/metrics` follow the player across tables; every earlier gauge measured one table and was green throughout.

## What Stops It Coming Back

`aMovedPlayerPlaysTheNextHand.law.test.ts` pins 1, 2, 6 and 7 and times a seven-player break against a 200 ms database. `aMovedPlayerIsSeatedWhereTheDealTakesThem.law.test.ts` asks the engine and the balancer the same question for every occupancy. The old pin "a tournament table never takes the last look" is replaced in `aMainSeatTakesTheNextHand.law.test.ts`: a must-move plan still never disturbs a tournament table.

## Not Changed

Players still leave a breaking table one at a time, on purpose. Moving the whole table in one database transaction was considered and rejected on the numbers: `fn_move_tournament_player` spends a mean 146 ms in the database (36,358 calls) holding `FOR NO KEY UPDATE` on the event row, which every other table's hand commit needs (20261119053909 shortened exactly that hold). Seven moves in one transaction would hold it for about a second and stop the rest of the event to save the breaking table the network part, about 0.5 s. Announcing every arrival first gives the destinations what they needed from it.

Busts still settle in hand order, about 0.6 s each. The general peak-load delay between 02:00 and 04:00 UTC belongs to the hand-gap work in #13986.
