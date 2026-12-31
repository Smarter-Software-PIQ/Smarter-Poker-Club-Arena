# A finished tournament is no longer reported as frozen (2026-12-31)

**What happened.** Between 07:54 and 08:05 UTC, `TournamentBustsNotRecorded` fired critical for four heads-up events (`4d2e30b9`, `5d96876c`, `f632cb4e`, `eed64d65`), and the owner was told "Tournament Is Frozen" for one of them. None was frozen. In each, the loser was recorded within 0.1 s of the last hand, the winner was paid, and the event completed within three seconds.

**Cause.** The engine keeps the bust clock outside the tournament manager, so that a hand-off cannot erase it (#15303). The clock ended only when a later watchdog pass saw a clean manager. When a pass landed in the second or two between the last hand and the end of the event, the manager was gone by the next pass, and the clock ran on until it was dropped after 15 minutes. `TournamentFreezeSignals.forget()` was written for this ("The tournament finished or was cancelled") and had no caller.

**Fix.** The clock and the hand-off count are forgotten when a verified final receipt is adopted, when a multi-day stage is bagged, when an operator closure settles, and when a manager starts or resumes an event that has already ended. A watchdog pass while a finished event closes its tables no longer starts the clock again.

**Unchanged.** The alert's threshold, its hold time and the 15-minute limit. An unfinished event still pages when its manager is gone. No restart or recovery rule changed.

**Test.** `server/src/observability/aFinishedEventHasNoBustWaiting.law.test.ts`.
