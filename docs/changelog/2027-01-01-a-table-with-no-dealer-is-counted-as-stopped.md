# A table with no dealer is counted as stopped

Two kinds of stopped table were in no number, so no alert could see them. Both
were found by stopping a real tournament in the freeze rehearsal (#15754).

**A table with no dealer.** A hand that cannot be saved ends its table's engine.
While the row stays locked, every replacement ends before it is ready. Such a
table has no seats loaded, and the stall list only takes tables with two players
who could be dealt in. In the rehearsal on today's engine eight players sat at a
dead table for seven minutes, the rest of the event dealt on, and nobody was
told. The stuck-table watchdog already knew since when each tournament table had
no running dealer. The stall watch is now told too, from 30 seconds on. A table
of an event that is over is left out.

**A table whose step never gets through.** A dealing step that runs out of its
time counted as progress, so that the table would not be rebuilt for being slow.
A table that kept retrying therefore never read more than about 20 seconds idle.
It is still not rebuilt, but the time since the first blocked step is now kept,
and the stall watch is told the longer of the two.

**What does not change.** When an alert is sent is decided in the database, as
before: breaks, add-ons, maintenance, a stop and a deal are excused, and a table
that nothing holds waits four minutes while the rest of its event still deals.
`/health`, the reaper and the hand-off of an event read the same clocks as
before.

**One event, one message.** A stopped table and a waiting knockout were two
messages about one event. Migration `20270101193211` (#15778) makes them one.

**Pinned by** `server/src/observability/stallWatchExposition.test.ts`,
`server/src/engine/DealStepBudget.test.ts` and
`server/src/engine/ALiveDecisionClockIsNotAStall.law.test.ts`.
