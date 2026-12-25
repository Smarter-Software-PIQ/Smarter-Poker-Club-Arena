# 2026-12-11: wall-clock laws measure the code, not the runner (lane L4 flaky-timing)

Three timing gates failed on shared runners on changes that did not touch what they guard, and each failure cost a
35-minute full CI rerun. A survey of the failed jobs since 2026-11-27 (GitHub Actions API, 652 failed test jobs) found
the same pattern in the engine cost laws on main's exact-engine qualification, which gates every engine release.
No bar was moved. Each fix makes the measurement read the code's own cost, or makes the code cheaper.

## 1. The tail-cost clock and statistic (`server/src/testing/tailCost.ts`)

- **Cause, part 1: the clock test.** `clockStepMs` judged the thread CPU clock by the SMALLEST step it moved. On
  Linux that clock moves in scheduler ticks (4 ms in the agent container, about 1 ms on the hosted runners), except
  that it moves by a few microseconds whenever the thread is switched out. Measured in the container: minimum step
  0.018-0.29 ms, median 1.2-3.3 ms. On a busy machine the clock was therefore read as fine, every decide was timed on
  a 4 ms tick, and a 2 ms decide read 0 or 4 ("max ms on 2.47 off 0.00"). Now the median step decides. #13153 landed
  the same fix independently while this was in review; this branch takes main's version of `clockStepMs` and its
  test.
- **Cause, part 2: the statistic.** Each node was judged on its median reading over the rounds. A median needs most
  readings undisturbed. On a busy runner that was not true of every node, and the tail figure is the mean of the
  three slowest nodes. Now each node is judged on its fastest reading. A machine can only slow a wall-clock reading,
  and a slow path slows every reading. This is the doctrine `relativeCost.ts` already uses. Bytes keep the median.
- **Evidence.** holdemFacingBetIsPlannedOnOwnEvidence on x86 at a load of 10-17 on two cores, with the same readings
  judged three ways at 15 rounds: fastest 1.42-1.71, lower quartile 1.55-2.45, median 1.31-2.99 (true 1.47, bar 2).
  omahaMultiwayValueBetIsPriced, which failed main's qualification at 2.01 and 2.02, reads 1.23-1.42 on x86.
- **Still catches regressions.** Tested with a deliberate 4 ms slow path in `holdemTurnPlanCells`: the new
  measurement reads tail 5.47 / 4.54 (fail), and the old one read 2.04 / 2.08 (barely failing). The staged law's
  mutation check passes (a slow path on 2 of 60 nodes, a 3x slowdown, an allocating loop and a burst all still
  break the bars). `tailCost.test.ts` adds pins for the tick clock with microsecond steps, for noise on the same
  nodes in most rounds, for noise in every round, and for a 2.5x slowdown under noise.
- `aHoldemOwnEvidencePlanIsFast.law.test.ts` now uses 21 rounds (34 nodes of about 2 ms, so the extra rounds are
  cheap). Stability at 11 rounds: 23 of 24 figures were within the bars across 12 runs at a load of 7-12 on two
  cores (the one miss read 2.48 at a load of about 10). Twenty-one rounds were chosen for more margin.

## 2. The one opponent record read (`OpponentRecordDecision.ts`)

- **Cause.** This was not noise. The read genuinely cost 2.7-2.9x the presumption read on x86, against a 3x bar
  (min over 180 rounds; 3.10 and 3.14 on main's qualification). A quarter of the read rebuilt the same counters from
  the installed packet on every call.
- **Fix.** The counters are built once per opponent per installed packet. Every caller gets its own copy, and the
  memo is dropped on install and on clear. The law now uses 41 rounds instead of 15 (still well under a second).
  It reads 1.49-2.00x, with 25 of 25 runs passing at a load of about 10 on two cores.
- **Still catches regressions.** A deliberate 10 µs slow path in `recordExploitCounters` reads 6.7-8.4x (fail).
  New pins: equal counters, distinct copies, a written copy never reaches the next read, and a new packet is read
  afresh.

## 3. The Lightning decision budget (`tests/e2e/support/lightningFoldFrames.ts`)

- **Cause.** The one-second presentation budget was measured from `Date.now()` in the test process, taken before
  the harness sent the decision frame. So the Playwright route that carries the frame from the test process into
  WebKit was charged to the app: 28871 and 28745 against 29000 on a loaded runner.
- **Fix.** `recordDecisionArrivals` stamps each frame that names a turn as it reaches the page's socket, on the
  page's clock and before the app's listeners run. It wraps whichever WebSocket class is on the window, including
  the one `routeWebSocket` installs after the init script runs. The gate now holds the time from arrival to a
  hit-testable decision to at most one second, and it fails loudly if the arrival was not stamped. Both callers
  install it before the page loads.
- **Evidence** (Chromium, synthetic page, 5 repeats each): a 1.5 s late delivery with a prompt app reads
  presentation 1-5 ms and passes, where the old measurement would have failed (28455). A prompt delivery with a
  1.5 s app delay reads presentation 1500-1509 ms and fails under both measurements. WebKit is not installable in the
  agent container, so the WebKit run of the gate is verified in CI.
