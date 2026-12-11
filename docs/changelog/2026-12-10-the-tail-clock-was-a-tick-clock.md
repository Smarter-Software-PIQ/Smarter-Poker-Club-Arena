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
