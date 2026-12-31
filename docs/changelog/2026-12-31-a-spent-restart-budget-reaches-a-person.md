# A Spent Restart Budget Reaches A Person (December 31, 2026)

Found by the independent review of the December 30 freeze fixes. Nothing here happened to players.

## What Was Wrong

#15313 gave the stall watchdogs one budget (three hand-offs of an event per hour) and spaced them at least ten minutes apart. Its refusal, "it pages once", was a `reportError` line, which is console output and reaches nobody. #15303, written the same night against the older code, pages `TournamentRestartLoop` on two hand-offs inside ten minutes. Hand-offs spaced ten minutes apart never read as two inside ten minutes, so:

- a stuck-table loop (hand-offs at 5, 15 and 25 minutes, each one reloading every table of the event) paged nobody, and
- once the budget, or a table's own three hand-offs, was spent, the engine did nothing more for that event and said so only in its log.

A stalled bust stage was already covered (`TournamentBustsNotRecorded` and the uncured bust alert). A dead table was not.

## The Fix

`GameServer.pageTournamentWatchdogLoop` raises a durable critical alert (`raiseFinancialAlert`, the same door the other "a restart did not cure it" alerts use, sharing their once per event per hour cadence) when:

- a watchdog hands an event on while an earlier hand-off is still in its budget, or hands it on a second time for the same table (`GameServer.tournament_watchdog_handoff_repeated`);
- a spent budget is refused (`GameServer.stalled_elimination_handoff_budget_exhausted`, `GameServer.stuck_tournament_handoff_budget_exhausted`);
- a table is past its own three hand-offs (`GameServer.stuck_tournament_table_handoffs_exhausted`).

One hand-off that works still pages nobody. No budget, spacing or restart rule changed.

Law: `server/src/aWatchdogNeverRestartsAnEventInALoop.law.test.ts` (four new cases; three fail on the code before this change).
