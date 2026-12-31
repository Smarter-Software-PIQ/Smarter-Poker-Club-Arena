# What A Horse Knows Of An Opponent Is Built Once Per Hand, Not Four Times Per Decision

**Symptom.** Tournament hands started late between 8 and 10 PM Chicago: 1 to 3% of them on December 25 to 27, 12.7%
on December 28, 12.5% on December 29. The time was not in the database. Every answer between two hands waited for a
turn of the engine's main thread, whose recent p95 delay went from 68 ms to 217 ms.

**Cause, read from a CPU sample of the serving engine** (run 53034110640, release `007f673f`, December 31 2:37 PM, 60
hands a minute). Preparing Horse requests was the largest single use of the thread: 8.5% of a core out of 28% busy.

| step                                 | December 22, 10:13 PM | December 31, 2:37 PM |
| ------------------------------------ | --------------------- | -------------------- |
| hands a minute                       | 130                   | 60                   |
| build the opponent packets           | under 0.1%            | 2.9%                 |
| decision key                         | 1.2%                  | 2.5%                 |
| size allowance                       | 0.65%                 | 1.4%                 |
| detached copy (the decision's share) | about 1.5%            | 0.9%                 |
| post to the worker                   | 0.5%                  | 0.8%                 |

Per action that is about five times what it was on December 22. The shared opponent record reached every player's
decision on December 28 (#14821, #14844): a few thousand more values per request, rebuilt for each opponent who
decided and then walked in full by each step, although a player's record changes only when he plays a hand.

**Fix.**

- `lib/keptImmutable.ts`: a plain value frozen all the way down and remembered, so its size and its canonical text are
  worked out once and its copy is itself. The freeze is the guarantee: a later write throws instead of leaving a stale
  answer behind.
- `OpponentHudStore`: each player's part of the record packet is built once per change of his rows and shared by
  everyone who decides against him; the lifetime packet's entries and priors are kept the same way. Live rows are
  copied before anything is frozen.
- `opponentRecordRead`: a cell's counters are built once per read instead of once per statistic (same order of
  additions, so the same numbers).

No Horse option, threshold or decision input changed. On real profiles all 3,640 decision keys of the benchmark are
identical before and after.

**Measured** with `server/scripts/bench-horse-request-main-thread.ts` (real profiles, eight-handed, everyone's record
changing every hand, CPU time): 5.3 ms per decision before, 2.3 to 2.8 ms after. Posting a frozen packet costs about
0.2 ms more than an unfrozen one; that is included, and is the price of the guarantee.

**Held by** `server/src/lib/keptImmutable.law.test.ts`, which counts values read, never time.

**Not claimed.** This is measured on a bench and one off-peak sample, not at the peak it is for. The proof is the same
profile and `ca_hand_gap_watch_history` between 8 and 10 PM on the release that carries it.
