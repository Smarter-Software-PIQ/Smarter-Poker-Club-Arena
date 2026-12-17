# A Tournament Seat Move Reads Its Destination Once

## What Broke

Hands after a tournament seat move were slow. On 2026-12-17 at 9:10 AM Chicago the hand after a seat move reached a p95
of 1,422 ms. The engine read the destination table twice for every move: once for the whole board when it planned the
move, then again, table by table, "at the door" just before it sent the move. Production edge logs show it plainly: at
12:24:15 to 12:24:21 PM Chicago on 2026-12-17 one event moved six players into one table, and each of the six moves was
preceded by its own three-request read of that table (tables, table_seats, tournament_players, about 110 to 150 ms each),
after the board read at 12:24:15.205 had already returned the same table. In the 24 hours to 12:30 PM Chicago there were
3,744 seat moves and 2,707 door-shaped destination reads.

## Cause

The door read was added on 2026-11-25 for one race: a late registrant taking the chair the balancer had planned between
planning and sending. It was right for that race, but it ran for every move, including moves planned from a board read a
moment earlier while entries were closed and no late registrant could arrive. Nothing told the door whether the plan's
board was still current, so it always paid a second read. For a parked gap move the door read ran after the source table
parked, in the window where the next deal waits.

## Fix

`server/src/tournament/TournamentManager.ts`:

- The sweep balance stage and the gap balance at a parked source now hand `executePlayerMoves` the board they planned
  from, with the board epoch and the time it was read.
- The board is trusted at the door only when the balance board epoch has not moved since it was read (any seat move,
  sweep admission or newly seen bust bumps it), and it is no older than 2 s while entries are open (the existing live
  prefetch limit) or 15 s once entries are closed (the existing prepared plan limit).
- Even then a planned chair is used only if it is free on that board and no seat landed at that destination after the
  board was read (every certified move records its landing in `emitTournamentSeatMovedEvent`, break members and replays
  included). Otherwise the move reads at the door exactly as before. A destination a durable table break holds is never
  sent.
- `fn_move_tournament_player` stays the authority. If it refuses a lost chair, the retry reads that destination fresh,
  as before, and that destination is read fresh for the rest of the batch.
- The gap plan prepared at hand settle (inside the completion hold, before the 1.5 s rest) now carries its board, so a
  parked gap move sends its seat move with no destination read after the park.

## Second Part: Earlier Bust And Seat Move Work

- Seat moves: the destination read now happens under the completion hold, at settle, instead of after the source parks.
  Only the move itself stands between the park and the next deal.
- Busts: the elimination wake and the gap plan already start at the hand settle edge, right after the accepted hand
  commits, before the rest. Starting them earlier would mean firing before the post-commit envelope in
  `ServerTableEngineSettlement.ts`, which would reorder bounty evidence and F06 custody against the accepted hand and
  touches the file PR #13581 is changing. That was not done. The mid-hand save is untouched.
- The measured slow bust on 2026-12-17 (9:57:30 AM Chicago, about 8 serial trips and about 1 s before the moves) is
  dominated by the rebuy window and the elimination function waiting on the tournament lock behind
  `process_tournament_rebuy`, which belongs to the rebuy-helpers lane.

## How It Is Pinned

`server/src/tournament/theDestinationIsReadOncePerMove.law.test.ts` (17 tests): a fresh plan board costs zero door reads
for one and for two destinations; entries open at 500 ms trusted and at 3 s read once; entries closed at 10 s trusted
and at 16 s read once; a moved epoch, a seat landed after the read, or a planned chair no longer free each cost exactly
one read; a lost chair costs exactly one fresh read; a break-held destination is never sent; no plan board reads as
before; the gap path end to end sends two moves with zero door reads; source guards keep both callers passing their
board. Forcing the board to be ignored fails 7 of the tests.

## Not Yet Verified

The effect in production rides the next certified engine cutover. After it, compare the hand after a seat move at the
7 to 11 PM Chicago peak against the 1,422 ms p95, and the count of "tournament move destination seat is occupied"
refusals against the baseline of 71 in 24 hours (about 1.9% of moves).
