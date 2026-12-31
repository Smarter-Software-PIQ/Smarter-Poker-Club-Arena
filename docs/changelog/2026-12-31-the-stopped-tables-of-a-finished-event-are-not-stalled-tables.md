# The stopped tables of a finished event are not stalled tables

Found by the audit that followed the December 31 "tournament frozen" page for
PLO4 Heads-Up 2, an event that had already finished and paid.

## What was wrong

The engine counts a table as stalled when it has two or more players who could
be dealt in and nothing has happened at it for two minutes. That count feeds
the "tables frozen" page, the "tables have stopped dealing" page and the
engine's own verdict on whether it is alive.

The count never asked whether the table's dealer was running. When a
tournament ends, its manager stops its tables and then removes them. If the
stop fails partway (a time bank not yet written down, a seat move not yet
confirmed) the tables are already stopped but not yet removed, and the manager
stays and retries. Those stopped tables still remember the players they last
held, so the final table of an event that ended in a deal, or every table of
an event that was cancelled, could be counted as a stalled table with players
waiting. Nobody was waiting: the event was over and paid, or cancelled and
refunded.

## What changed

A stopped table whose own tournament says it is over now counts no players
who could be dealt in, so none of the stall readers see it. "Over" means one
of two things the engine knows for certain:

- the finish is committed: every place is paid;
- the cancellation is committed: every refund is settled. The manager did not
  have a way to say this, so it was given one. It is set once, at the moment
  the engine holds the settled cancellation receipt, and never unset.

A stopped table of a tournament that is still RUNNING is a table with players
and no dealer. It keeps counting exactly as before.

The stopped table of an ended event is still shown by the "tournament tables
not running" numbers until its manager finishes stopping.

## Looked at, and left unchanged

The sweep that removes stopped tournament tables nobody owns still skips a
table whose manager is in the map, ended event or not. Removing such a table
from under its manager could not be shown to be safe: the manager's retried
stop, the closure of a cancelled event and the custody hand-over between
engine generations all check that the exact stopped table is still
registered, and a rule already written in the code says only the tournament
manager may remove its own table. The manager's own retry removes it.

## Where

- `server/src/GameServer.ts`: `tableLivenessSnapshot`,
  `acknowledgeTournamentAbortBoundary`
- `server/src/tournament/TournamentManagerBase.ts`:
  `hasCommittedCancellation`, `noteCancellationCommitted`
- Law: `server/src/theStoppedTablesOfAFinishedEventAreNotStalledTables.law.test.ts`

Engine change. It reaches production with the next engine release.
