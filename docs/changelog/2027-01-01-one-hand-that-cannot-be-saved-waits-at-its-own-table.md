# One hand that cannot be saved waits at its own table

**What was wrong.** One locked row at one table stopped every table of its
tournament for about two minutes. The freeze rehearsal (#15754) showed it: 4 of 4
tables silent because one hand could not be saved. On December 26, 2026 at
9:31 PM Central the database answered nobody for under a minute, 19 tables were
ended that way, and four events stood for up to one and a half to four minutes.

**Why.** `retainHandContinuation` asked four times, about 34 seconds, and then
gave up. The engine was ended, and the hand could only be taken up by another
lease generation. A generation is the whole event, so every table was handed on.

**The change.** The write is byte-identical and answered with the same receipt
however often it is sent. The engine that still owns the hand and the lease now
asks again until it is answered, and only its own table waits. No turn is
published before its save, so no player's clock runs on the wait. It lets go, and
is fenced as before, when the whole event is being handed on anyway, when a
maintenance break needs the table, when it no longer owns the hand, or after ten
minutes. A refusal that is an answer is never repeated.

**He is told which table.** A table that waits this way, or whose last result is
still being saved, is now on the stall watch's list with the whole wait. Migration
`20270101200926` lets "Tables Are Stuck After A Hand" name that event and table instead
of saying it cannot tell, and ties the message to the event so that no second one
follows.

**Pinned by** `server/src/engine/aHandThatCannotBeSavedWaitsAtItsOwnTable.law.test.ts`,
`server/src/observability/stallWatchExposition.test.ts` and
`tests/unit/anOwnerAlertIsLimitedPerGame.pg.test.ts`.
