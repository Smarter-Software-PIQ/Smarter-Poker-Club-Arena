# A tail figure is judged on each node's median over the rounds (2026-12-10)

## What failed

`server/src/engine/aStagedOmahaOptionHasNoSlowTail.law.test.ts:225` failed
Server Engine with `tail 2.04 > 2` on a pull request that touched no engine
code. The tail figure is the mean of the slowest three readings out of 180
nodes. `tailCostGaps` took that figure per round and judged the median of five
rounds, so each round's figure was decided by the three readings the shared
runner disturbed most (360 decides a round), and the median moved once three
rounds were disturbed anywhere.

## The fix (src/testing/tailCost.ts)

With three or more rounds, each node's readings are first reduced to their
median over the rounds (`perNodeMedian`), per arm, for ms and bytes, and the
four figures are taken from those. A disturbance now has to hit the SAME node
in most rounds to count, which runner noise does not do and a real slow path
always does. The bars are unchanged (2026-12-02 ruling: never loosen a bar for
noise; make the measurement robust).

## Proof

- `src/testing/tailCost.test.ts`, six new cases on synthetic readings: noise on
  a different node each round passes (it FAILS on the previous judgement), and
  a 3x slowdown on every node (tail 3.00), a slow path on 1% of nodes, a slow
  path missing from one round, and an allocation burst all still fail.
- The law's mutation case gains a real 3x slowdown (each decide done three
  times on every node): fails with tail > 2.4, as required.
- All 118 staged options (Omaha postflop and hold'em) measured once with both
  judgements on a contended 2-CPU container: mean difference +0.01, no option
  not on KNOWN_SLOW_TAIL above 1.65 under either. Repeated runs of
  omahaMultiwayValueBetIsPriced: per-node median 1.45-1.65 (spread 0.2), the
  previous judgement 1.15-1.54 (spread 0.4).

Other timing laws: `aHoldemOwnEvidencePlanIsFast` uses the same
`tailCostGaps` (three rounds) and gets the same judgement. The `relativeCost`
laws take the fastest of many alternating rounds, which noise cannot raise.

Engine-test only; no runtime engine code changed, so nothing waits for a
cutover.
