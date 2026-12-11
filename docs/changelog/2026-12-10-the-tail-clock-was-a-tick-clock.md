# The tail-cost clock was a scheduler-tick clock (2026-12-10, follow-up to #13141)

## What still failed after #13141

The per-node median (#13141) went in. After it, CI still failed
`aStagedOmahaOptionHasNoSlowTail` (`omahaMultiwayValueBetIsPriced`, `tail 2.07 > 2`).
A scan of every failed Server Engine shard in the last 300 failed runs (check-run
annotations) found the same law failing on five shards (1, 3, 4, 5, 7). It read
`tail 2.04 > 2` five times, which looks like discrete readings rather than random
noise. `aHoldemOwnEvidencePlanIsFast` failed the same way (`tail 2.03`, `2.05`,
`2.09`). The shard does not matter: both laws travel between shards with the
measured durations.

## The cause

Thread CPU time on Linux (`process.threadCpuUsage`, getrusage RUSAGE_THREAD) is
accounted per scheduler tick. In 200 ms of busy work in a CI-class container the
clock moved 4.00 ms per step 27 times and by 0.001-1.4 ms a few times (a context
switch settles a partial tick). `clockStepMs` took the SMALLEST step seen (0.001
ms), so it called the clock fine. As a result every decide (1-13 ms) was timed in
whole ticks: the readings were 4.0, 8.0, 12.0 and 16.0 ms (dumped per node), and
the three-reading tail moved by a whole tick between runs. The 2026-12-07 coarse
clock fallback (wall clock plus a descheduled retry) existed, but this min-step
detector never switched it on.

## The fix (`server/src/testing/tailCost.ts`)

`clockStepMs` now returns the MEDIAN step over 100 ms. A tick clock is now read as
coarse, so decides are timed on the nanosecond monotonic clock with the existing
descheduled retry and the per-node median. A Mac's fine CPU clock is still read
as fine. The bars are unchanged.

## Proof

- `tailCost.test.ts`: a tick clock with occasional sub-tick steps reads as coarse
  (4 ms). This fails on the previous detector.
- `omahaMultiwayValueBetIsPriced` on the same container, in the law: tail 1.48
  and 1.59, against 1.34-1.90 on the tick clock. `aHoldemOwnEvidencePlanIsFast`:
  1.38 (its decides take about 1.2 ms, under one tick).
- The law's mutation cases still break the bars: a slow path on 2 of 60 nodes,
  an allocating loop, an allocation burst, and a real 3x slowdown (each decide
  run three times).

## Not changed, recorded

Two other users of the same tick clock:

- The engine's shadow-stage re-decision charge
  (`HorseOptionShadowStage.ts` / `horseDecision/workerRuntime.ts`) uses
  `threadCpuUsage` too, so on Linux its per-decision charge is quantized to
  ticks.
- `handlers/playerHudLoad.test.ts` reads `process.cpuUsage()` against absolute
  budgets.

Neither is a ratio law. They are for their owners.

## Follow-up (2026-12-11, coordinator ruling on #13153)

The clock fix stood up on CI. `omahaMultiwayValueBetIsPriced` then read
`tail 2.08 > 2` on a clock that reads real time. That is the option's own
computation: a joint sample per bet size and caller count roughly doubles the
slowest multiway decides.

- The ruling asked for both KNOWN_SLOW_TAIL and off-only. The repository does not allow both: a staged option must
  take shadow (`aListedOptionInShadowStageNeverChangesTheActedDecision`), and an off-only option takes none. So the
  option is held OFF-ONLY in `HorseOptionSwitch.ts` (status `hold`) and UNSTAGED from `OPTION_SHADOW_STAGE`, which
  keeps it out of the tail law; `KNOWN_SLOW_TAIL` and its maximum of 5 are unchanged. Re-staging it brings it back
  under the bars before any switch row. Following the satellite precedent, an off-only option needs no cost law, so
  its `HorseOptionCostProof` entry is commented out (its law file still runs), and its acted-receipt entry leaves
  `scripts/ops/horse-option-acted-receipts.json`. Migration
  `20261211141429_horse_option_hold_multiway_value_bet_off_only.sql` is one
  `fn_ca_horse_option_register(..., true, 'none', ...)` call. No live behaviour changes: the option is default OFF,
  Evidence NOT MET, and production has no switch row for it (read 2026-12-11). The migration needs installing.
- Owner-lane fix: reuse one joint sample across bet sizes and caller counts,
  with a regrade proof. Then it is re-staged, must meet the tail bars, its cost-proof line is restored and the
  off-only hold is lifted by name.

`theOmahaPeopleTablesPerPlayerAreFast` and
`theFacingBetTablesPerPlayerAreFast` failed tonight with "on 18-77 ms"
against a few ms off. Their worst-case check took the best of three
back-to-back wall readings per node, so one stall or major collection on a
loaded runner covered all three. They now read `measureTailCost`'s per-node
fastest of three readings taken in three rounds over every node, which uses
the same meter (CPU less major GC, or wall clock with a descheduled retry on a
tick clock). The bars are unchanged.

`tailCost.test.ts` adds two cases:
- a stall in one round does not reach the node;
- a node slow every time stays slow and breaks `3 x off + 5 ms`.
