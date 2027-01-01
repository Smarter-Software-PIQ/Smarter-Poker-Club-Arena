# An alert never holds up the write that raised it (2027-01-01)

**What was wrong.** Money and game writes raise alerts inside their own transactions. The owner page route ran there too, and locked one row per kind of alert and the owner's one conversation until the writer committed. Two writes that raised two kinds in opposite order deadlocked and one of them failed. A write behind a long one waited for it. `fn_ca_raise_drift_incident` did the same with the incident a finding folds into, and the reliability intake waited up to two seconds.

**Why it broke.** A page is a side effect, but it was written as part of the write. Every alert shared its locks, so the more alerts a bad hour raised, the more writes they held up.

**The fix.** The alert row now only queues its page. The existing ten second job `ca-bulk-read-gives-way-10s` sends the pages after the commit, one per transaction; no job was added, because every minute already starts the 25 jobs it may. A finding whose incident is locked waits 50 ms and is then filed after the commit. The route's own text and rules are unchanged.

**What keeps it fixed.** `tests/unit/anAlertNeverHoldsUpItsWriter.pg.test.ts` shows each deadlock on the bodies production held, then runs the same writers on the fix: opposite order, five kinds each from eight writers, and forty writers beside one that stays open. A law refuses a trigger that runs the route in the writer's transaction. The weekly drill checks the queue, and the hourly watch sends an overdue page and tells the agents.
