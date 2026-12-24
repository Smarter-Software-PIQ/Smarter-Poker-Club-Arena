# The boot waits only for what it uses (2026-12-23)

The 13:00Z cutover to a18eaa603 took 61.4 s from process start to a dealer that may deal (`EngineReleaseBootDealerReadySlow`,
limit 45 s). It was the worst but one of a rising series: 45.6 s on Dec 19, 48 to 52 s through Dec 22, then 55.5, 67.0 and
61.4 s. Backup reaches the same point in about 8 s.

Two causes, read from the database's request log for that boot and the code. Backup has neither: its rehearsal engine
has no Horse journal directory and its copy holds few hands with a person.

**1. The journal walk was back in front of the decision workers.** The lane started at 13:00:30.7 and no worker made its
first read until 13:00:48.2. Before a worker is created the lane measures the journal archives with `du`, unless a cheap
lower bound already admits `sufficientShards`. That number was the fixed maximum, 8, which is right for the 16-thread
host of October. The host became 8 threads on 2026-12-13 and runs 4 workers; it had 33 GiB free at this cutover, so 8
could never be proved and every boot walked. The boot now asks for the count this host will run
(`sufficientJournalShards`), and for nothing when `HORSE_DECISION_WORKERS` is set, because the disk never bounds that.
The worker count is the same in every case. `/health` then shows the lower bound as `journalShardCapacity`.

**2. Each worker read about 270 MB it did not use.** The exploit rebuild reads the hands with a person of the last 72 h,
1,000 a page, one page after another. Such hands went from 5,726 (Dec 19) to 12,673 (Dec 23), so the read reached its
12,000 cap and became the last thing the boot waited for (its pages ran from 13:00:48 to 13:01:25). A page was 22.7 MB, of
which `observationIdentity` and the unread part of `publicNode` were about 17 MB. The computed column
`fn_horse_boot_actions` (migration 20261223140943) leaves those out: 5.8 MB a page. Until the migration is installed the
plain column answers, at the cost of one refused request.

Not measured on engine-01: the next cutover's `bootPhases` is the measurement. What is left on the critical path is the
saved-profile read, which stops at its own 30 s budget.

Tests: `lane.test.ts` (the count is the measured one at every capacity, on every host), `horseDecisionJournal/config.test.ts`
(four archives, 33 GiB free, no walk), `HorseExploitHydrator.test.ts` (the smaller column, the fallback, and that no
rebuild reads a field it leaves out).
