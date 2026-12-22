# A Breaking Table Is Moved At Its Own Boundary, And A Seat Move Is Never Announced As A Wait (2026-12-22)

Owner report, with a screenshot of Nightly 35K (18f7c294) table 84, hand 63117503: a "Balancing Tables / Next Hand Starts Momentarily" pill over a table with four players left. Dan: "Users should never get a 'Balancing Tables' 'Next Hand Starts Momentarilly' notification, tables should auto break in real time and directly move the players when they are needed / ready... players should never be 'waiting' in an online MTT."

## What Happened On That Table

All times UTC, 2026-12-22, read from `hand_history`, `smarter_private.f06_operations` and `tournament_seat_move_receipts`.

| Time        | Event                                                                                   |
| ----------- | --------------------------------------------------------------------------------------- |
| 04:25:17.68 | Hand 63117503 starts, seven players.                                                    |
| 04:25:48.79 | The table is chosen to break (park requested), 29 s before its hand ends.               |
| 04:26:17.48 | The hand ends (all in showdown: 4.75 s hold, 1.5 s rest; normal next deal 04:26:23.73). |
| 04:26:24.26 | First player moved.                                                                     |
| 04:26:25.66 | Seventh player moved. One at a time, about 225 ms each.                                 |

The pill was on screen from the end of the hand until each player left: 6.8 to 8.2 s. On a breaking table its second line was also untrue, because no next hand starts there.

## Two Defects

### 1. The Pill (Client)

`src/utils/boundaryHoldBanner.ts` (added 2026-11-21, #11654) showed the pill whenever the engine named `tournament_move` in `pause_owners` and no hand was in progress. The engine raises that owner when the table is chosen, so the pill showed through the ordinary showdown hold of every balance move and table break, about 1,800 a day, including moves that add no time at all. A second form with the same title ("Waiting To Move You To An Active Table") was shown to the last player left on a breaking table.

Before 2026-11-21 the same seconds passed on a silent felt. The pill did not shorten the wait; it described it.

### 2. The Wait (Engine)

Seat-move receipts against each source table's last hand, 2026-12-13 to 2026-12-22:

| Kind                         | Per day      | First player leaves, relative to the table's normal next deal | Spread of one table's moves           |
| ---------------------------- | ------------ | ------------------------------------------------------------- | ------------------------------------- |
| Single seat balance (1 to 3) | 830 to 1,500 | median 0.3 to 1.2 s BEFORE; p90 2.9 to 7.5 s after            | none                                  |
| Table break (4 or more)      | 276 to 533   | median 1.2 to 2.4 s AFTER; p90 8.2 to 27.6 s after            | median 1.1 to 1.5 s; p90 1.7 to 3.7 s |

A single seat source is moved at its own park edge (2026-10-26) and inside a running sweep (2026-12-01). A breaking table was left out both times. The comment at its park edge says so: "A break source (durable) still goes to the sweep, which owns its park record." Its park only asked for a sweep, and that sweep worked the break in its balance stage, after every stage before it.

Live `poker_tournament_elimination_sweep_step_ms` on engine build 832e1450 the same morning (1,989 sweeps): a sweep averages 1.44 s (80 percent between 0.5 and 2 s, 15 percent over 2 s). Before the balance stage it runs terminal cleanup (120 ms), the wake read, roster reads (137 ms each, 2.7 per sweep), rebuys (352 ms on 59 percent of sweeps), every bust of the pass (607 ms each, p90 2 s) and the finish checks. A table that parked while a sweep was already running waited for the rest of that sweep as well.

## The Change

**`server/src/tournament/TournamentManager.ts`:** `serveParkedBoundaryBalanceWithinSweep()`, the hook every sweep stage already calls for a parked single seat source, now first calls `serveParkedTournamentBreakWithinSweep()`. When a durable break (`park_requested` or `begun`) has its source dealer parked at the boundary, the sweep works it there through the same visit the balance stage makes: `recoverTournamentBreak` inside the break visit window (reconcile, prepare, begin, dispatch, retire). One attempt before the bust stage, made only while no bust is waiting to be recorded, and one after it per sweep; the balance stage keeps its own visit. It stands down beside the balance stage's own visit, a fresh plan, an unknown park or move outcome, a pending retirement, incomplete discovery, a mixed recovery, the event's break, the freeze, a finished event and a spent work budget.

Nothing about the durable break, its proofs, its door or its order changes; only when it is looked at.

**`src/utils/boundaryHoldBanner.ts`, `src/pages/TablePage.tsx`:** `tournament_move` selects no banner, and the lone player banner (`awaiting_balance`, `isAwaitingTournamentBalance`) is removed. Hand-for-hand, Chests Opening, Final Table Deal and Finalizing Tournament are unchanged.

## Hardening

- `server/src/tournament/aBreakingTableIsMovedAtItsOwnBoundary.law.test.ts` (19 cases): a parked break is worked at the next yield point inside the visit window; a table still playing is left alone; nothing is read with no break open; the bust rule; one attempt per side of the bust stage per sweep; every stand-down condition; a thrown visit is reported, redriven and closes the window; the hook reaches the break before it can return for want of a single seat source.
- `tests/a-seat-move-is-never-announced-as-a-wait.law.test.ts`: no combination of pause owners that is only a seat move selects a banner, adding a seat move to another hold changes nothing on the felt, and the words and the lone player banner stay out of the client source.
- `tests/unit/boundaryHoldBanner.test.ts` and `tests/wave2-client-tournament-ux-and-standings.law.test.ts` moved to the new rule in the same commit.

## What This Does Not Change

- **One player at a time.** A break's players are still moved one after another (about 225 ms each, 1.2 s for a full table), because the engine allows one move operation per owner on a source and the outcome of each move is proven before the next. Moving a whole table in one database transaction is a larger change to the move door and is not in this pull request.
- **Not prepared under the hold.** The reads and the begin still start when the table parks, after the showdown hold. Starting them while the hold plays needs the engine to prove a park earlier than the pause gate.
- **The wait at the new table.** A moved player joins the next hand there. Measured over the last 36 hours (6,244 moves): median 22.7 s, p75 40.4 s, p90 63.4 s from the move to the next deal at the destination. That is the hand already in progress at the destination, not a hold.

## Verification Plan

After the engine release that carries this change: on a field of 40 or more tables, the first player of a table break leaves within about a second of the table's normal next deal at the median and within 3 s at p90 (same query as the table above), `poker_tournament_elimination_sweep_step_ms{step="boundary_break"}` shows the visits, and `after_seat_move_unintended_p95_ms` in `ca_hand_gap_watch_history` falls. The client half is verified at `build-info.json` on both origins and by a table break with no pill.
