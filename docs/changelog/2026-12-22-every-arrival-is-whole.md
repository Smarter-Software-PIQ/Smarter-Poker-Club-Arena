# Every Arrival Is Whole (2026-12-22)

The follow-up to [a moved seat changes tables once](2026-12-22-a-moved-seat-changes-tables-once.md). Dan asked for every other way a player arrives at a table to be checked the same way, for the first hand after a move, and for anything left unfinished. The built app was replayed and read once per animation frame.

## What was found, and the line that was changed

| Found                                                                                                                        | Why it was there                                                                                                                       | Fix                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A player moved into their own turn could wait about 3 seconds to act when the table's row was slow (2,954 ms in the replay). | The first fix held the old table until everything had arrived and never asked whether the new table was already waiting on the player. | `prepareSeatMove` ends the hold the moment the engine says it is their turn. The warm socket now follows the turn through its deltas (`peekWarmActor`). |
| The loading cover came back over the new table after a slow move.                                                            | A tournament's felt waits for the event's format, and the format was carried only once the slow row had answered.                      | A chair moves inside one game, so the game is carried before any read (`carrySameGame`). The row still has the last word.                               |
| A refresh during the player's own turn could stay under "Loading Table" for up to 12 seconds.                                | Only Lightning took the cover off a running turn.                                                                                      | Every game does, within one second of the engine saying so.                                                                                             |
| Entering Lightning opened on six empty chairs and "?/?", then nine chairs, then the blinds.                                  | The first fix left Lightning rooms out, assuming a room describes itself when it opens. It does not.                                   | A room is prepared like any other destination, from its engine state. Its opponents still walk in one by one: that is Lightning's own arrival motion.   |
| 24 tests failed for a root user and nobody else.                                                                             | `standby-engine.sh` turns on its real host checks when `id -u` is 0, and root writes through a read-only folder.                       | The test shell answers as an ordinary user, and the read-only case is asserted only where the system can refuse.                                        |

## What was checked and is already right

- **Old tabs.** `NewVersionBanner` already finds a newer build, reloads a hidden tab with no open table, never reloads over a live table, and asks in the lobby once the tables close. Its law covers each case. Nothing was added.
- **Opening from another page, a reload, a dropped link, a break, and two tables moving together.** Each shows a whole table and never an empty or half-drawn one. They are now replayed in CI.
- **The first hand after a move.** The right cards, stack and buttons, and the tab says "Your Turn" when the move happened on another table.
- **Announcing a move sooner.** The engine already tells the player the moment the move is confirmed. Any earlier would send a player to a table before the move is certain, so nothing was changed.

## How it is held

`tests/live-turn/arriving-at-a-table.pw.ts` runs beside the moved-seat gate in `ci.yml`. The causes are pinned in `tests/a-moved-seat-changes-tables-once.law.test.ts` and `tests/engine-socket-mux.test.ts`. No engine, database or money code was changed.
