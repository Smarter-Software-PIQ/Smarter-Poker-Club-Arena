# A Boundary Move Reads Its Chair Once (2026-12-17)

## What Was Wrong

A tournament table that moves a player out at its hand boundary is parked
until the move commits, and its 1.5 s rest is already running. Everything the
move does after the park is serial, so nothing of it can hide under the rest
unless it is short.

Measured in production, 2026-12-16 10:00 to 2026-12-17 10:00 Chicago, on
hands dealt by a table that had just moved a player out (hand_history joined
to tournament_seat_move_receipts on the source table):

| Measure                                             | Value                  |
| --------------------------------------------------- | ---------------------- |
| Hands after a move out                              | 1,195                  |
| Started more than 250 ms after the owed rest        | 380 (32%)              |
| Park to the move's database stamp, p50 / p90        | 564 / 2,591 ms         |
| Move stamp to the next HAND_START, p10 / p50 / p90  | 699 / 1,020 / 1,308 ms |
| Hands after a move IN (the destination never parks) | 650, 21 over           |

Engine log, 2026-12-17 07:00 to 09:30 Chicago, 113 parked sources: park to
the plan 326 ms (p50), park to the certified move 696 ms, certified move to
the next "Hand #" line 281 ms, and about 275 ms more to HAND_START for the
two continuation saves. Median 1.26 s of a 1.5 s rest, so any slow step is an
unintended delay.

## Why It Broke

The plan prepared under the hold (2026-11-20) was meant to leave only the
move at the park. On the serving engine it was usable at 18 of 98 parks:
58 were voided because the board epoch had moved (a bust anywhere in the
event, a sweep, a seat-move batch) and 22 were not ready. So four of five
parked sources read the board at the boundary and then, about 90 ms later,
read the same destination again "at the door" (2026-11-25) before the move
was sent. `after_seat_move_over_budget` in `ca_hand_gap_watch_history` ran 118
to 208 a day from 2026-12-05 to 2026-12-12 and 314 to 532 a day from
2026-12-13 to 2026-12-16. What changed on 2026-12-13 was not isolated here;
the events measured above were rebuy events busting and rebuying constantly,
and each bust moves the epoch.

## What Changed

`TournamentManager.balanceParkedGapSourcesHighPriority` now hands the board it
read at the boundary, with the time the read answered, to
`executePlayerMoves`. `chairFromTheBoundaryBoard` takes the first move's chair
into each destination from that board while it is at most
`DOOR_BOARD_MAX_AGE_MS` (150 ms) old. A prepared plan, an older board, a
second move into one destination, a destination missing from the board and a
destination a break claimed since the read all read at the door exactly as
before. The database door (`fn_move_tournament_player`) is unchanged and is
still the authority: a chair taken in that window is refused with a clean
rollback, and the existing retry reads a fresh chair and sends a new request
id. A source shedding to several tables skips its batched door read the same
way.

`/metrics` now counts where each chair came from:
`poker_tournament_move_door_chair_source_total{source="boundary_board"|"door_read"|"batch_read"}`.

## How It Is Pinned

- `server/src/tournament/aBoundaryMoveReadsItsChairOnce.law.test.ts`
  (`docs/laws.d/server-src-tournament-aBoundaryMoveReadsItsChairOnce.md`):
  no second read on a fresh board; every fallback to the door read; the retry
  after a lost chair; the board is the one the drain read, untouched by the
  planner; a prepared plan never passes a board; the 150 ms ceiling and the
  single call site.
- `server/src/tournament/aMoveTakesAChairThatIsFreeWhenItLands.law.test.ts`
  is unchanged and still passes: with no fresh board every move reads at the
  door.

## What This Does Not Fix

It removes one of about eight serial round trips. It does not change:

- The event's change lane. Every rebuy, bust and move of one event waits for
  one exclusive key, `R(id)`. Over the same 24 hours
  `process_tournament_rebuy` ran p50 651 ms, p90 3,246 ms, p99 8,114 ms
  (7,491 calls), and a parked source's move waits behind each one
  (`fn_move_tournament_player` p50 190 ms, p99 2,506 ms). This is the tail.
- The same lock on the bust path: `fn_f06_begin_hand` and
  `fn_f06_retain_hand_continuation` lock the table row and every seat of the
  table, and wait for a rebuy or elimination that holds one of those seats.
  Hand 56117e58 at 15:22:26 UTC waited 886 ms in one continuation save.
- The four trips after the move (seat reload, hand reservation, two
  continuation saves, about 556 ms). They need the roster the move leaves.

## The Continuation Write Was Measured And Left Alone

`fn_f06_retain_hand_continuation`: 517,705 calls in 24 hours against 47,628
committed hands, 10.9 a hand, p50 123 ms, p90 156 ms, p99 270 ms at the
database (171 ms mean seen by the engine). Each call is one controller batch:
the anchor, the opening batch, then one per player action. The lane persists a
batch before any consumer sees it, and the database accepts only
`sequence + 1`. Fewer calls would mean showing an action before it is durable
or holding an action back until the next one, so the count is the guarantee
itself. Nothing was changed.
